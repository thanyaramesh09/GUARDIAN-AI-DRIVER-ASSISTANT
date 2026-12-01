"use client";
import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Play,
  Square,
  Volume2,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { api, time } from "../lib/api";
export function LiveCamera({
  kind,
  vehicle,
  sessions,
  refresh,
}: {
  kind: "cabin" | "road";
  vehicle: string;
  sessions: any[];
  refresh: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    stream = useRef<MediaStream | null>(null);
  const active = useRef<string | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    abort = useRef<AbortController | null>(null),
    cancelled = useRef(false);
  const frames = useRef(new Map<string, string>()),
    lastVideo = useRef({ media: -1, wall: 0 }),
    audio = useRef<AudioContext | null>(null),
    beepAt = useRef(0);
  const [session, setSession] = useState<string | null>(null),
    [running, setRunning] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]),
    [device, setDevice] = useState(""),
    [consent, setConsent] = useState(false),
    [sound, setSound] = useState(false);
  const [seat, setSeat] = useState([0, 0, 1, 1]),
    [obscured, setObscured] = useState(false),
    [manual, setManual] = useState(false),
    [ear, setEar] = useState(0.21),
    [closure, setClosure] = useState(2),
    [neutral, setNeutral] = useState({ pitch: 0, yaw: 0 });
  const [live, setLive] = useState<any>(null),
    [alert, setAlert] = useState<any>(null),
    [clock, setClock] = useState(Date.now()),
    [view, setView] = useState<"driver" | "objects" | "smoking">(
      kind === "cabin" ? "driver" : "objects",
    );
  const current = sessions.find((s) => s.id === session);
  const result = live?.session_id === session ? live : current?.latest;
  const reliable =
    running &&
    result &&
    clock - Date.parse(result.observed_at) < 5000 &&
    current?.health !== "unavailable";
  const calibration = result?.calibration;
  const imageTime =
    view !== "driver"
      ? (view === "smoking"
          ? result?.smoking_detection_timestamp
          : result?.detection_timestamp) == null
        ? null
        : new Date(
            Math.round(
              (view === "smoking"
                ? result.smoking_detection_timestamp
                : result.detection_timestamp) * 1000,
            ),
          ).toISOString()
      : result?.observed_at;
  const evidence = imageTime ? frames.current.get(imageTime) : null;
  async function discover() {
    try {
      if (navigator.mediaDevices)
        setDevices(
          (await navigator.mediaDevices.enumerateDevices()).filter(
            (d) => d.kind === "videoinput",
          ),
        );
    } catch {
      setError("Camera enumeration unavailable. Open on localhost or HTTPS.");
    }
  }
  useEffect(() => {
    void discover();
    return () => {
      cancelled.current = true;
      void stop();
      void audio.current?.close();
    };
  }, []);
  useEffect(() => {
    const reading = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.session_id === active.current) {
        setLive(data);
        setClock(Date.now());
      }
    };
    window.addEventListener("guardian:reading", reading);
    return () => window.removeEventListener("guardian:reading", reading);
  }, []);
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => setClock(Date.now()), 500);
    return () => clearInterval(interval);
  }, [running]);
  useEffect(() => {
    const incoming = (event: Event) => {
      const item = (event as CustomEvent).detail;
      if (item.session_id !== active.current) return;
      if (item.status !== "active") {
        setAlert((previous: any) =>
          previous?.id === item.id ? null : previous,
        );
        return;
      }
      setAlert(item);
      if (
        sound &&
        audio.current &&
        Date.now() - beepAt.current > 5000 &&
        Date.now() - Date.parse(item.observed_at) < 6000
      ) {
        const osc = audio.current.createOscillator(),
          gain = audio.current.createGain();
        osc.frequency.value = 760;
        gain.gain.value = 0.12;
        osc.connect(gain);
        gain.connect(audio.current.destination);
        osc.start();
        osc.stop(audio.current.currentTime + 0.4);
        beepAt.current = Date.now();
      }
    };
    window.addEventListener("guardian:event", incoming);
    return () => window.removeEventListener("guardian:event", incoming);
  }, [sound]);
  async function stop() {
    cancelled.current = true;
    if (timer.current) clearTimeout(timer.current);
    abort.current?.abort();
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    const id = active.current;
    active.current = null;
    setRunning(false);
    setLive(null);
    setAlert(null);
    frames.current.clear();
    if (id)
      try {
        await api(`/sessions/${id}/stop`, { method: "POST", keepalive: true });
        refresh();
      } catch (e) {
        setError(
          `Camera stopped locally; backend stop failed: ${(e as Error).message}`,
        );
      }
  }
  async function start() {
    setBusy(true);
    setError("");
    cancelled.current = false;
    setLive(null);
    setAlert(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error("Camera unsupported. Use localhost or HTTPS.");
      const camera = await navigator.mediaDevices.getUserMedia({
        video: {
          ...(device
            ? { deviceId: { exact: device } }
            : { facingMode: kind === "cabin" ? "user" : "environment" }),
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 20, max: 24 },
        },
        audio: false,
      });
      if (cancelled.current) {
        camera.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = camera;
      await discover();
      if (video.current) {
        video.current.srcObject = camera;
        await video.current.play();
      }
      if (cancelled.current) {
        camera.getTracks().forEach((t) => t.stop());
        return;
      }
      lastVideo.current = { media: -1, wall: Date.now() };
      const data = await api(`/vehicles/${vehicle}/sessions`, {
        method: "POST",
        body: JSON.stringify({
          kind,
          source: `browser camera: ${camera.getVideoTracks()[0].label || kind}`,
          consent,
          config: {
            seat,
            eyes_obscured: obscured,
            calibration_mode: manual ? "manual" : "auto",
            eyes_validated: manual,
            ear_threshold: ear,
            eye_closed_seconds: closure,
            pose_calibrated: manual,
            neutral_pitch: neutral.pitch,
            neutral_yaw: neutral.yaw,
          },
        }),
      });
      if (cancelled.current) {
        camera.getTracks().forEach((t) => t.stop());
        await api(`/sessions/${data.id}/stop`, {
          method: "POST",
          keepalive: true,
        });
        return;
      }
      active.current = data.id;
      setSession(data.id);
      setRunning(true);
      setClock(Date.now());
      refresh();
      camera.getVideoTracks()[0].addEventListener(
        "ended",
        () => {
          void stop();
          setError(
            "Camera disconnected. Reconnect and start monitoring again.",
          );
        },
        { once: true },
      );
      void capture();
    } catch (e) {
      await stop();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function capture() {
    if (
      cancelled.current ||
      !active.current ||
      !video.current ||
      !canvas.current
    )
      return;
    const v = video.current,
      c = canvas.current,
      started = performance.now();
    if (v.currentTime === lastVideo.current.media) {
      if (Date.now() - lastVideo.current.wall > 2000) {
        await stop();
        setError("Camera frames stopped arriving. Reconnect the camera.");
        return;
      }
      timer.current = setTimeout(() => void capture(), 60);
      return;
    }
    if (v.readyState >= 2 && v.videoWidth) {
      lastVideo.current = { media: v.currentTime, wall: Date.now() };
      const scale = Math.min(640 / v.videoWidth, 480 / v.videoHeight);
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      const timestamp = new Date().toISOString(),
        image = c.toDataURL("image/jpeg", 0.82);
      frames.current.set(timestamp, image);
      while (frames.current.size > 100)
        frames.current.delete(frames.current.keys().next().value!);
      abort.current = new AbortController();
      try {
        await api(`/sessions/${active.current}/frames`, {
          method: "POST",
          signal: abort.current.signal,
          body: JSON.stringify({ image, observed_at: timestamp }),
        });
        setError("");
      } catch (e) {
        if (
          (e as any).status === 409 &&
          (e as Error).message === "Session stopped"
        ) {
          await stop();
          setError(
            "The backend restarted and ended this session. Start monitoring again to create a fresh calibrated session.",
          );
          return;
        }
        if (!cancelled.current) setError((e as Error).message);
      }
    }
    if (!cancelled.current)
      timer.current = setTimeout(
        () => void capture(),
        Math.max(5, 60 - (performance.now() - started)),
      );
  }
  async function settings(changes: {
    eyes_obscured?: boolean;
    recalibrate?: boolean;
  }) {
    if (!active.current) return;
    try {
      await api(`/sessions/${active.current}/config`, {
        method: "PATCH",
        body: JSON.stringify(changes),
      });
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function enableSound() {
    try {
      if (!audio.current || audio.current.state === "closed")
        audio.current = new AudioContext();
      await audio.current.resume();
      setSound((value) => !value);
    } catch {
      setError("Browser audio unavailable");
    }
  }
  const showBoxes = reliable && view !== "driver";
  return (
    <section className="g-card g-camera-card">
      <div className="g-card-head">
        <div>
          <span className="g-eyebrow">
            {kind === "cabin"
              ? "DRIVER, OCCUPANTS & BEHAVIOUR"
              : "FORWARD-FACING CAMERA"}
          </span>
          <h2>{kind === "cabin" ? "Cabin monitoring" : "Road monitoring"}</h2>
        </div>
        <span className={`g-tag ${reliable ? "g-good" : ""}`}>
          {!running
            ? "Camera off"
            : !reliable
              ? "Waiting for inference"
              : kind === "cabin"
                ? calibration?.state === "ready"
                  ? "Drowsiness monitoring active"
                  : calibration?.state === "suspended"
                    ? "Eye assessment suspended"
                    : "Calibrating driver"
                : "Road detector active"}
        </span>
      </div>
      <div className="g-video">
        <video
          ref={video}
          muted
          playsInline
          aria-label={`${kind} live camera preview`}
        />
        {!running && (
          <div className="g-camera-empty">
            <Camera size={36} />
            <strong>Start your camera to monitor actual observations</strong>
            <span>Local processing. No raw video retained.</span>
          </div>
        )}
        <span className="g-video-label">
          {running ? "LIVE PREVIEW" : "CAMERA OFF"} · {kind.toUpperCase()}
        </span>
      </div>
      <canvas ref={canvas} hidden />
      <div className="g-toolbar">
        <label>
          Camera{" "}
          <select
            value={device}
            disabled={running || busy}
            onChange={(e) => setDevice(e.target.value)}
          >
            <option value="">Default {kind} camera</option>
            {devices.map((d, i) => (
              <option value={d.deviceId} key={d.deviceId || i}>
                {d.label || `Camera ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
        <button disabled={running || busy} onClick={discover}>
          Refresh cameras
        </button>
        <button
          className="g-primary"
          disabled={busy || (!running && !consent)}
          onClick={() => (running ? void stop() : void start())}
        >
          {running ? <Square size={15} /> : <Play size={15} />}{" "}
          {busy
            ? "Connecting…"
            : running
              ? "Stop monitoring"
              : "Start monitoring"}
        </button>
        <button onClick={enableSound}>
          <Volume2 size={15} />
          {sound ? "Audio enabled" : "Enable audio alerts"}
        </button>
      </div>
      <label className="g-check">
        <input
          type="checkbox"
          checked={consent}
          disabled={running}
          onChange={(e) => setConsent(e.target.checked)}
        />{" "}
        I consent to local camera analysis and retained event measurements.
      </label>
      {kind === "cabin" && (
        <div
          className={`g-calibration ${reliable && calibration?.state === "ready" ? "ready" : ""}`}
        >
          <div>
            <strong>
              {!running
                ? "Automatic driver calibration"
                : calibration?.state === "ready"
                  ? "Driver calibrated"
                  : calibration?.state === "suspended"
                    ? "Eye assessment suspended"
                    : "Calibrating your eyes & neutral pose"}
            </strong>
            <p>
              {!running
                ? "After starting, look straight with both eyes open and keep still for 3 seconds. Calibration runs automatically."
                : calibration?.message ||
                  "Waiting for the first usable driver frame…"}
            </p>
          </div>
          {running && (
            <>
              <progress
                max={1}
                value={calibration?.progress || 0}
                aria-label="Driver calibration progress"
              />
              <span>{Math.round((calibration?.progress || 0) * 100)}%</span>
              <button onClick={() => void settings({ recalibrate: true })}>
                <RefreshCw size={14} /> Recalibrate
              </button>
            </>
          )}
          <label className="g-check">
            <input
              type="checkbox"
              checked={obscured}
              onChange={(e) => {
                setObscured(e.target.checked);
                if (running) void settings({ eyes_obscured: e.target.checked });
              }}
            />{" "}
            Wearing sunglasses / eyes obscured — suspend eye metrics
          </label>
          <small>
            Automatic eyewear rejection is not guaranteed. Use this control when
            eyes cannot be assessed.
          </small>
        </div>
      )}
      {alert && (
        <div className="g-live-alert" role="alert">
          <AlertTriangle size={22} />
          <div>
            <strong>{alert.type.replaceAll("_", " ")}</strong>
            <span className="g-tag">
              {alert.severity} · {alert.status}
            </span>
            <p>{alert.rule}</p>
            <small>
              Saved backend event · {time(alert.observed_at)} · {alert.id}
            </small>
          </div>
          <button onClick={() => setAlert(null)}>Dismiss panel</button>
        </div>
      )}
      {(error || current?.error) && (
        <p role="alert" className="g-error">
          {error || current.error}
        </p>
      )}
      {running && result && result.model_version !== "guardian-live-v2" && (
        <p className="g-error">
          The AI service is still running the previous code. Stop GUARDIAN with
          Ctrl+C in its startup terminal, run npm run dev again, then restart
          monitoring to load the connected models and automatic calibration.
        </p>
      )}
      {running && !reliable && (
        <p className="g-notice">
          Camera preview is on, but no fresh inference is available. Driver and
          medical state cannot currently be assessed.
        </p>
      )}
      {reliable && (
        <>
          <p className="g-muted">
            {result.visibility} · {time(result.observed_at)} ·{" "}
            {result.throughput_fps ?? "—"} eye frames/s · fast path{" "}
            {result.fast_path_ms ?? "—"} ms · end-to-end {result.latency_ms} ms
            · object worker {result.object_inference_ms ?? "acquiring"} ms
          </p>
          {kind === "cabin" && (
            <>
              <div className="g-metrics">
                <Metric
                  label="Eye Aspect Ratio (measured)"
                  value={result.raw_ear?.toFixed(3)}
                />
                <Metric
                  label="Learned closed-eye threshold"
                  value={result.ear_threshold?.toFixed(3)}
                />
                <Metric
                  label="Continuous eye closure"
                  value={
                    result.ear == null
                      ? null
                      : `${result.closure_seconds?.toFixed(1)} s`
                  }
                />
                <Metric
                  label="PERCLOS · 60 s"
                  value={
                    result.perclos == null
                      ? result.ear != null
                        ? `Observing ${Math.floor(result.valid_eye_seconds || 0)} / 30 valid seconds`
                        : null
                      : `${(result.perclos * 100).toFixed(1)}%`
                  }
                />
                <Metric
                  label="Blinks · 60 s"
                  value={
                    result.blink_count_60s ??
                    (result.ear != null
                      ? result.throughput_fps < 10
                        ? "Needs at least 10 fps"
                        : `Observing ${Math.floor(result.valid_eye_seconds || 0)} / 30 valid seconds`
                      : null)
                  }
                />
                <Metric
                  label="Last blink duration"
                  value={
                    result.last_blink_duration == null
                      ? result.ear != null && result.throughput_fps >= 10
                        ? "No completed blink observed"
                        : null
                      : `${(result.last_blink_duration * 1000).toFixed(0)} ms`
                  }
                />
                <Metric
                  label="Head pitch from neutral"
                  value={
                    result.relative_pitch == null
                      ? null
                      : `${result.relative_pitch.toFixed(1)}°`
                  }
                />
                <Metric
                  label="Head turn from neutral"
                  value={
                    result.relative_yaw == null
                      ? null
                      : `${result.relative_yaw.toFixed(1)}°`
                  }
                />
                <Metric
                  label="Visible occupants"
                  value={result.visible_occupants}
                />
              </div>
              <p className="g-muted">
                {result.face_state} · {result.eye_state} · Valid eye coverage{" "}
                {result.valid_eye_seconds ?? 0}s / 60s.{" "}
                {result.blink_assessment}
              </p>
              <div className="g-activity-grid">
                {Object.entries(result.activity || {}).map(
                  ([name, item]: [string, any]) => (
                    <div key={name} className={item.active ? "observed" : ""}>
                      <strong>{item.title}</strong>
                      <span>{item.state}</span>
                      {item.active && (
                        <small>
                          {item.duration_seconds?.toFixed(1)} / 2.0 seconds of
                          supporting evidence ·{" "}
                          {item.confidence == null
                            ? "confidence unavailable"
                            : `${(item.confidence * 100).toFixed(0)}% object confidence`}
                        </small>
                      )}
                    </div>
                  ),
                )}
              </div>
              <p className="g-muted">
                Drinking observations do not establish alcohol content. No
                criminal intent is inferred.
              </p>
            </>
          )}
          <div className="g-evidence-head">
            <h3>Timestamp-matched analysis</h3>
            {kind === "cabin" && (
              <label>
                View{" "}
                <select
                  value={view}
                  onChange={(e) =>
                    setView(e.target.value as "driver" | "objects" | "smoking")
                  }
                >
                  <option value="driver">Driver landmarks</option>
                  <option value="objects">
                    Phone / container / object detections
                  </option>
                  <option value="smoking">Cigarette detections</option>
                </select>
              </label>
            )}
          </div>
          {evidence ? (
            <>
              <svg
                className="g-evidence"
                viewBox={`0 0 ${result.image_width} ${result.image_height}`}
                role="img"
                aria-label="Actual processed frame with aligned detections"
              >
                <image
                  href={evidence}
                  width={result.image_width}
                  height={result.image_height}
                />
                {showBoxes ? (
                  result.detections
                    ?.filter(
                      (b: any) =>
                        imageTime &&
                        Math.abs(b.observed_at - Date.parse(imageTime) / 1000) <
                          0.01,
                    )
                    .map((b: any, i: number) => (
                      <g key={i}>
                        <rect
                          x={b.box[0]}
                          y={b.box[1]}
                          width={b.box[2] - b.box[0]}
                          height={b.box[3] - b.box[1]}
                          fill="none"
                          stroke="#25ffe1"
                          strokeWidth="2"
                        />
                        <text
                          x={Math.max(5, b.box[0])}
                          y={Math.max(16, b.box[1] - 5)}
                          fill="#fff"
                          stroke="#082c36"
                          strokeWidth=".4"
                          fontSize="15"
                        >
                          #{b.track_id} {b.label}{" "}
                          {(b.confidence * 100).toFixed(0)}%
                        </text>
                      </g>
                    ))
                ) : (
                  <>
                    {result.driver_face_box && (
                      <rect
                        x={result.driver_face_box[0]}
                        y={result.driver_face_box[1]}
                        width={
                          result.driver_face_box[2] - result.driver_face_box[0]
                        }
                        height={
                          result.driver_face_box[3] - result.driver_face_box[1]
                        }
                        fill="none"
                        stroke="#27ead2"
                        strokeWidth="2"
                      />
                    )}
                    {result.eye_contours?.map((eye: number[][], i: number) => (
                      <polygon
                        key={i}
                        points={eye.map((point) => point.join(",")).join(" ")}
                        fill="#27ead233"
                        stroke="#27ead2"
                        strokeWidth="1"
                      />
                    ))}
                  </>
                )}
              </svg>
              <p className="g-muted">
                Analyzed frame {time(imageTime)}
                {showBoxes
                  ? ` · ${result.object_age_seconds ?? "—"} s old`
                  : ""}
                . This is the actual source frame; boxes are never drawn onto a
                different live frame.
              </p>
            </>
          ) : (
            <p className="g-notice">
              {view === "objects"
                ? "Object worker is acquiring a frame."
                : "Waiting for a matching analyzed frame."}
            </p>
          )}
          {result.object_error && (
            <p className="g-error">
              Object worker error: {result.object_error}
            </p>
          )}
          <details>
            <summary>Model availability and class support</summary>
            <p className="g-muted">
              Face: {result.landmarks}. Hands: {result.hand_landmarks}.
            </p>
            {Object.entries(result.models || {}).map(
              ([name, m]: [string, any]) => (
                <p className="g-muted" key={name}>
                  <strong>{name}</strong>: {m.state} ·{" "}
                  {m.classes?.join(", ") || m.required_classes?.join(", ")}{" "}
                  {m.error || ""}
                </p>
              ),
            )}
          </details>
        </>
      )}
      {kind === "cabin" && (
        <details className="g-config">
          <summary>
            Advanced: driver seat region & manual calibration{" "}
            {running ? "(stop to change)" : ""}
          </summary>
          <fieldset disabled={running || busy}>
            <p className="g-muted">
              Select the driver's region in the unmirrored frame. Multiple faces
              inside the region suspend driver assessment.
            </p>
            <div className="g-form-row">
              {["Left", "Top", "Width", "Height"].map((label, i) => (
                <label key={label}>
                  {label} (0–1)
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={seat[i]}
                    onChange={(e) =>
                      setSeat(
                        seat.map((n, j) =>
                          j === i ? Number(e.target.value) : n,
                        ),
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <label className="g-check">
              <input
                type="checkbox"
                checked={manual}
                onChange={(e) => setManual(e.target.checked)}
              />{" "}
              Use manually verified EAR threshold / neutral pose instead of
              automatic calibration
            </label>
            {manual && (
              <div className="g-form-row">
                <label>
                  Closed EAR threshold
                  <input
                    type="number"
                    min={0.1}
                    max={0.4}
                    step={0.01}
                    value={ear}
                    onChange={(e) => setEar(Number(e.target.value))}
                  />
                </label>
                <label>
                  Neutral pitch
                  <input
                    type="number"
                    min={-180}
                    max={180}
                    value={neutral.pitch}
                    onChange={(e) =>
                      setNeutral({ ...neutral, pitch: Number(e.target.value) })
                    }
                  />
                </label>
                <label>
                  Neutral yaw
                  <input
                    type="number"
                    min={-180}
                    max={180}
                    value={neutral.yaw}
                    onChange={(e) =>
                      setNeutral({ ...neutral, yaw: Number(e.target.value) })
                    }
                  />
                </label>
              </div>
            )}
            <label>
              Prolonged eye-closure threshold (seconds)
              <input
                type="number"
                min={1}
                max={5}
                step={0.1}
                value={closure}
                onChange={(e) => setClosure(Number(e.target.value))}
              />
            </label>
          </fieldset>
        </details>
      )}
    </section>
  );
}
function Metric({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <span>{label}</span>
      <strong>{value ?? "Acquiring / unavailable"}</strong>
    </div>
  );
}
