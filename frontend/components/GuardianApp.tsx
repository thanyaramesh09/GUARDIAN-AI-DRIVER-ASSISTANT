"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { io } from "socket.io-client";
import {
  Activity,
  AlertTriangle,
  Ambulance,
  BarChart3,
  Bell,
  Camera,
  Car,
  ChevronRight,
  FileClock,
  HeartPulse,
  Home,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Siren,
  UserRound,
  Wifi,
  Eye,
  EyeOff,
  ArrowRight,
} from "lucide-react";
import { API, api, time, type SafetyEvent, type Snapshot } from "../lib/api";
import { LiveCamera } from "./LiveCamera";
import { VehicleMap } from "./VehicleMap";
const nav = [
  ["dashboard", "Overview", Home],
  ["live-monitoring", "Live monitoring", Camera],
  ["driver-monitoring", "Driver awareness", Eye],
  ["road-hazards", "Road intelligence", Car],
  ["medical-monitoring", "Medical monitoring", HeartPulse],
  ["post-accident", "Post-accident triage", Ambulance],
  ["alerts", "Notification centre", Bell],
  ["history", "Session history", FileClock],
  ["analytics", "Analytics", BarChart3],
  ["settings", "System & privacy", Settings],
  ["profile", "Your profile", UserRound],
] as const;
const empty: Snapshot = {
  events: [],
  sessions: [],
  unread: 0,
  location: null,
  vehicleGps: null,
  retention_days: 7,
};
export function GuardianApp({ page }: { page: string }) {
  const router = useRouter(),
    path = usePathname();
  const [user, setUser] = useState<any>(null),
    [vehicles, setVehicles] = useState<any[]>([]),
    [vehicle, setVehicle] = useState(""),
    [snapshot, setSnapshot] = useState<Snapshot>(empty),
    [health, setHealth] = useState<any>(null),
    [error, setError] = useState(""),
    [connection, setConnection] = useState("Connecting"),
    [menu, setMenu] = useState(false),
    [filter, setFilter] = useState("all");
  const [emergency, setEmergency] = useState(false);
  const modal = useRef<HTMLElement | null>(null);
  const updating = useRef(false);
  const mounted = useRef(true);
  const knownEvents = useRef(new Map<string, string>());
  const deliverEvent = useCallback((event: any) => {
    if (knownEvents.current.get(event.id) === event.status) return;
    knownEvents.current.set(event.id, event.status);
    if (knownEvents.current.size > 2000)
      knownEvents.current.delete(knownEvents.current.keys().next().value!);
    window.dispatchEvent(new CustomEvent("guardian:event", { detail: event }));
  }, []);
  const refresh = useCallback(async () => {
    if (!vehicle || updating.current) return;
    updating.current = true;
    try {
      const data = await api(`/vehicles/${vehicle}/snapshot`);
      if (mounted.current) {
        for (const event of data.events) deliverEvent(event);
        setSnapshot(data);
        setError("");
      }
    } catch (e) {
      if (mounted.current) {
        setError((e as Error).message);
        if ((e as any).status === 401) router.replace("/login");
      }
    } finally {
      updating.current = false;
    }
  }, [vehicle, router, deliverEvent]);
  useEffect(() => {
    mounted.current = true;
    Promise.all([api("/auth/me"), api("/vehicles")])
      .then(([u, v]) => {
        setUser(u);
        setVehicles(v);
        setVehicle(v[0]?.id || "");
      })
      .catch((e) => {
        if (e.status === 401) router.replace("/login");
        else setError(e.message);
      });
    return () => {
      mounted.current = false;
    };
  }, [router]);
  useEffect(() => {
    if (!vehicle) return;
    void refresh();
    const socket = io(API, {
      withCredentials: true,
      transports: ["websocket", "polling"],
    });
    let last = 0;
    socket.on("connect", () => {
      setConnection("Connected");
      void refresh();
    });
    socket.on("disconnect", () =>
      setConnection("Disconnected; recovering from database"),
    );
    socket.on("connect_error", () =>
      setConnection("Realtime unavailable; polling persisted state"),
    );
    socket.on("event", (event) => {
      deliverEvent(event);
      void refresh();
    });
    socket.on("component", () => void refresh());
    socket.on("reading", (sample) => {
      window.dispatchEvent(
        new CustomEvent("guardian:reading", { detail: sample }),
      );
      if (Date.now() - last > 500) {
        last = Date.now();
        setSnapshot((previous) => ({
          ...previous,
          sessions: previous.sessions.map((s) =>
            s.id === sample.session_id
              ? { ...s, health: "receiving", latest: sample, error: undefined }
              : s,
          ),
        }));
      }
    });
    const poll = setInterval(() => void refresh(), 2000);
    const healthPoll = async () => {
      try {
        setHealth(await api("/health"));
      } catch {
        setHealth(null);
      }
    };
    void healthPoll();
    const healthTimer = setInterval(() => void healthPoll(), 15000);
    return () => {
      socket.disconnect();
      clearInterval(poll);
      clearInterval(healthTimer);
    };
  }, [vehicle, refresh, deliverEvent]);
  async function update(event: SafetyEvent, status: string) {
    try {
      await api(`/vehicles/${vehicle}/events/${event.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
      router.replace("/login");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    if (!emergency) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(
        modal.current?.querySelectorAll<HTMLElement>(
          'button,a[href],input,select,textarea,[tabindex="0"]',
        ) || [],
      );
    focusable()[0]?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setEmergency(false);
        return;
      }
      if (e.key === "Tab") {
        const items = focusable();
        if (!items.length) return;
        const first = items[0],
          last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      previous?.focus();
    };
  }, [emergency]);
  const cabin = snapshot.sessions.find(
    (s) => s.kind === "cabin" && !s.ended_at,
  );
  const road = snapshot.sessions.find((s) => s.kind === "road" && !s.ended_at);
  const latest =
    cabin?.health === "receiving" &&
    Date.now() - Date.parse(cabin.latest?.observed_at) < 5000
      ? cabin.latest
      : null;
  const roadEvents = snapshot.events.filter((e) => e.type.startsWith("road_"));
  const title = nav.find((n) => n[0] === page)?.[1] || "Emergency support";
  if (!user)
    return (
      <main className="g-loading">
        <ShieldCheck size={40} />
        <h1>Connecting to GUARDIAN</h1>
        <p>{error || "Checking your secure session…"}</p>
        <Link href="/login">Go to sign in</Link>
      </main>
    );
  return (
    <div className={`g-shell ${menu ? "g-menu-open" : ""}`}>
      <a className="g-skip" href="#main">
        Skip to content
      </a>
      <aside className="g-sidebar">
        <Link href="/dashboard" className="g-brand">
          <span>
            <ShieldCheck size={25} />
          </span>
          <div>
            GUARDIAN<small>VEHICLE SAFETY INTELLIGENCE</small>
          </div>
        </Link>
        <p className="g-nav-label">WORKSPACE</p>
        <nav aria-label="Main navigation">
          {nav.map(([route, label, Icon]) => (
            <Link
              href={`/${route}`}
              key={route}
              aria-current={path === `/${route}` ? "page" : undefined}
              className={path === `/${route}` ? "active" : ""}
              onClick={() => setMenu(false)}
            >
              <Icon size={18} />
              {label}
              {route === "alerts" && snapshot.unread > 0 && (
                <b>{snapshot.unread}</b>
              )}
            </Link>
          ))}
        </nav>
        <div className="g-sidebar-foot">
          <span className="g-tag">
            <Wifi size={13} />
            {connection === "Connected"
              ? "Realtime connected"
              : "Check connection"}
          </span>
          <p>
            Local processing.
            <br />
            Evidence you can inspect.
          </p>
          <button onClick={() => setEmergency(true)} className="g-sos">
            <Siren size={18} /> Emergency support
          </button>
        </div>
      </aside>
      <div className="g-content">
        <header className="g-topbar">
          <div className="g-breadcrumb">
            <button
              className="g-menu"
              onClick={() => setMenu(!menu)}
              aria-label="Toggle navigation"
              aria-expanded={menu}
            >
              <Menu size={20} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>{title}</strong>
          </div>
          <div className="g-header-actions">
            <button
              className="g-header-emergency"
              onClick={() => setEmergency(true)}
              aria-label="Open emergency support"
            >
              <Siren size={17} />
              <span>Emergency</span>
            </button>
            <Link
              href="/alerts"
              className="g-bell"
              aria-label={`${snapshot.unread} active notifications`}
            >
              <Bell size={19} />
              {snapshot.unread > 0 && <span>{snapshot.unread}</span>}
            </Link>
            <details className="g-profile">
              <summary>
                <span>{user.name.slice(0, 1).toUpperCase()}</span>
                {user.name}
              </summary>
              <div>
                <p>{user.email}</p>
                <button onClick={logout}>
                  <LogOut size={15} /> Sign out
                </button>
              </div>
            </details>
          </div>
        </header>
        <main id="main" className="g-main">
          <div className="g-page-heading">
            <div>
              <span className="g-eyebrow">
                GUARDIAN / {page.replaceAll("-", " ").toUpperCase()}
              </span>
              <h1>
                {page === "dashboard" ? "Every observation matters." : title}
              </h1>
              <p>
                {page === "dashboard"
                  ? "Your vehicle, driver, and health signals — with the evidence in view."
                  : "Real sources. Timestamped evidence. Clear limits."}
              </p>
            </div>
            <label className="g-vehicle">
              <Car size={18} />
              <select
                aria-label="Select vehicle"
                value={vehicle}
                onChange={(e) => {
                  setVehicle(e.target.value);
                  setSnapshot(empty);
                }}
              >
                {vehicles.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {error && (
            <div className="g-error" role="alert">
              {error} · Displayed readings may be stale.
              <button onClick={() => void refresh()}>Retry</button>
            </div>
          )}
          <div className="g-status-strip">
            <Activity size={16} />
            <span>
              API {error ? "unavailable" : health?.api || "checking"} · database{" "}
              {error ? "not verified" : health?.database || "checking"}
            </span>
            <span>{connection}</span>
            <span>
              Vehicle telemetry{" "}
              {snapshot.vehicleGps ? "configured GPS" : "unavailable"}
            </span>
          </div>
          {page === "dashboard" && (
            <>
              <div className="g-kpis">
                <Kpi
                  icon={Camera}
                  label="Cabin source"
                  value={cabin?.health || "Disconnected"}
                  detail={
                    latest
                      ? `${latest.visible_occupants ?? "—"} visible occupants`
                      : "Cannot assess driver state"
                  }
                />
                <Kpi
                  icon={HeartPulse}
                  label="Camera pulse estimate"
                  value={
                    latest?.pulse?.bpm
                      ? `${latest.pulse.bpm} bpm`
                      : "Unavailable"
                  }
                  detail={latest?.pulse?.state || "No usable camera signal"}
                />
                <Kpi
                  icon={AlertTriangle}
                  label="Stored road observations"
                  value={String(roadEvents.length)}
                  detail="Recent retained events · path relevance unknown"
                />
                <Kpi
                  icon={Bell}
                  label="Needs attention"
                  value={String(snapshot.unread)}
                  detail="Active backend events"
                />
              </div>
              <div className="g-dashboard-grid">
                <VehicleMap
                  vehicle={vehicle}
                  location={snapshot.location}
                  gps={snapshot.vehicleGps}
                  events={snapshot.events}
                />
                <section className="g-card">
                  <div className="g-card-head">
                    <div>
                      <span className="g-eyebrow">PRIORITY FEED</span>
                      <h2>Latest observations</h2>
                    </div>
                    <Link href="/alerts">View all →</Link>
                  </div>
                  <EventList
                    events={snapshot.events.slice(0, 4)}
                    update={update}
                  />
                </section>
              </div>
              <div className="g-grid-two">
                <SourceCard
                  kind="Cabin"
                  session={cabin}
                  href="/driver-monitoring"
                />
                <SourceCard kind="Road" session={road} href="/road-hazards" />
              </div>
              <System health={health} />
            </>
          )}
          {[
            "live-monitoring",
            "driver-monitoring",
            "medical-monitoring",
          ].includes(page) && (
            <>
              <LiveCamera
                kind="cabin"
                vehicle={vehicle}
                sessions={snapshot.sessions}
                refresh={refresh}
              />
              {page === "live-monitoring" && (
                <LiveCamera
                  kind="road"
                  vehicle={vehicle}
                  sessions={snapshot.sessions}
                  refresh={refresh}
                />
              )}
              <Medical session={cabin} sessions={snapshot.sessions} />
            </>
          )}
          {page === "road-hazards" && (
            <>
              <LiveCamera
                kind="road"
                vehicle={vehicle}
                sessions={snapshot.sessions}
                refresh={refresh}
              />
              <VehicleMap
                vehicle={vehicle}
                location={snapshot.location}
                gps={snapshot.vehicleGps}
                events={snapshot.events}
              />
              <section className="g-card">
                <h2>Road observations</h2>
                <p className="g-muted">
                  Objects are tracked in image space. Lane intersection,
                  stopped-vehicle classification, distance, and
                  time-to-collision require additional calibration and models.
                </p>
                <EventList events={roadEvents} update={update} />
              </section>
            </>
          )}
          {page === "alerts" && (
            <section className="g-card">
              <div className="g-card-head">
                <div>
                  <h2>Notification centre</h2>
                  <p className="g-muted">
                    {snapshot.unread} active · acknowledgements persist across
                    sessions
                  </p>
                </div>
                <label>
                  Show{" "}
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="all">All statuses</option>
                    <option value="active">Active</option>
                    <option value="acknowledged">Acknowledged</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </label>
              </div>
              <EventList
                events={snapshot.events.filter(
                  (e) => filter === "all" || e.status === filter,
                )}
                update={update}
              />
            </section>
          )}
          {["history", "analytics"].includes(page) && (
            <History
              snapshot={snapshot}
              vehicle={vehicle}
              refresh={refresh}
              analytics={page === "analytics"}
            />
          )}
          {["post-accident", "emergency"].includes(page) && (
            <Incident
              vehicle={vehicle}
              refresh={refresh}
              events={snapshot.events.filter(
                (e) => e.type === "manual_incident",
              )}
            />
          )}
          {page === "settings" && (
            <>
              <System health={health} />
              <section className="g-card">
                <h2>Privacy & retention</h2>
                <p>
                  Local inference processes camera frames in memory. Raw frames
                  and audio are not recorded. Event evidence stores timestamps,
                  rules, measurements and detection boxes.
                </p>
                <p>
                  Events, readings and location logs expire after{" "}
                  {snapshot.retention_days} days. Change RETENTION_DAYS in the
                  backend environment and restart. You can delete a session and
                  its associated events and readings from Session history.
                </p>
                <p className="g-muted">
                  Camera and browser-location controls are opt-in. Map tiles go
                  to OpenFreeMap; raw video is never sent to an external AI
                  service. No facial identity recognition is used.
                </p>
                <h3>Dependencies</h3>
                <p className="g-muted">
                  Vehicle GPS, routing, contact medical sensors, emergency
                  dispatch and GUARDIAN AI have no configured adapters. They
                  remain unavailable. Camera sources currently support
                  browser-accessible webcams; recorded evaluation clips are a
                  test-only input.
                </p>
              </section>
            </>
          )}
          {page === "profile" && (
            <section className="g-card">
              <h2>{user.name}</h2>
              <p>{user.email}</p>
              <p className="g-muted">
                Your monitoring sessions and vehicles are accessible only
                through your authenticated account. Password reset is not
                available because no email delivery service is configured.
              </p>
              <button onClick={logout}>Sign out</button>
            </section>
          )}
          <details className="g-assistant">
            <summary>
              <ShieldCheck size={20} />
              <span>
                GUARDIAN AI <small>Evidence & system context</small>
              </span>
              <span className="g-tag">Service unavailable</span>
            </summary>
            <div>
              <p>
                No AI service is configured. Your accessible state contains{" "}
                {snapshot.events.length} recent retained events and{" "}
                {snapshot.unread} active notifications.
              </p>
              <p className="g-muted">
                Open an event to inspect its exact rule, measurements, model
                version and source. No diagnosis or safety score is inferred.
              </p>
            </div>
          </details>
          <footer className="g-footer">
            GUARDIAN · Assistive research system{" "}
            <span>
              Camera estimates require validation. Missing data never means
              safe.
            </span>
          </footer>
        </main>
      </div>
      {emergency && (
        <div className="g-modal-backdrop">
          <section
            ref={modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="emergency-title"
            className="g-modal"
          >
            <button
              aria-label="Close emergency support"
              onClick={() => setEmergency(false)}
            >
              Close
            </button>
            <h2 id="emergency-title">Emergency support</h2>
            <p>
              Automatic calling and dispatch are not configured. If immediate
              assistance is needed, contact your local emergency service
              directly.
            </p>
            <p className="g-muted">
              Recording an incident creates a private report only. It does not
              contact anyone.
            </p>
            <Link
              className="g-primary"
              href="/post-accident"
              onClick={() => setEmergency(false)}
            >
              Record a manual incident
            </Link>
          </section>
        </div>
      )}
    </div>
  );
}
function Kpi({
  icon: Icon,
  label,
  value,
  detail,
}: {
  icon: any;
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <section className="g-kpi">
      <div>
        <span>{label}</span>
        <Icon size={19} />
      </div>
      <strong>{value}</strong>
      <small>{detail}</small>
    </section>
  );
}
function SourceCard({
  kind,
  session,
  href,
}: {
  kind: string;
  session: any;
  href: string;
}) {
  return (
    <section className="g-card g-source-card">
      <Camera size={30} />
      <div>
        <h2>{kind} monitoring</h2>
        <p>
          {session
            ? `${session.health} · ${session.source}`
            : "No camera session running"}
        </p>
        <p className="g-muted">
          {session?.latest
            ? `Last observation: ${time(session.latest.observed_at)}`
            : "Start a camera to collect actual observations."}
        </p>
      </div>
      <Link href={href}>
        Open controls <ArrowRight size={15} />
      </Link>
    </section>
  );
}
function EventList({
  events,
  update,
}: {
  events: SafetyEvent[];
  update: (event: SafetyEvent, status: string) => void;
}) {
  return events.length ? (
    <div className="g-events">
      {events.map((e) => (
        <article className="g-event" key={e.id}>
          <div
            className={`g-event-icon ${e.severity === "HIGH" ? "g-danger" : ""}`}
          >
            <AlertTriangle size={19} />
          </div>
          <div className="g-event-content">
            <div className="g-event-title">
              <strong>{e.type.replaceAll("_", " ")}</strong>
              <span className="g-tag">
                {e.severity} · {e.status}
              </span>
            </div>
            <p>{e.rule}</p>
            <small>
              {time(e.observed_at)} · {e.source}
            </small>
            <details>
              <summary>Inspect evidence</summary>
              <dl>
                <dt>Event ID</dt>
                <dd>{e.id}</dd>
                <dt>Session</dt>
                <dd>{e.session_id || "Manual incident"}</dd>
                <dt>Model / rule version</dt>
                <dd>{e.model_version || "Manual user report"}</dd>
                <dt>Confidence</dt>
                <dd>
                  {e.confidence == null
                    ? "Not applicable"
                    : `${(e.confidence * 100).toFixed(1)}%`}
                </dd>
                <dt>Created</dt>
                <dd>{time(e.created_at)}</dd>
              </dl>
              <pre>
                {JSON.stringify(
                  {
                    measurements: e.measurements,
                    evidence: e.evidence,
                    location: e.location || "Unavailable",
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
            <div className="g-toolbar">
              {e.status === "active" && (
                <button onClick={() => update(e, "acknowledged")}>
                  Acknowledge
                </button>
              )}
              {e.status !== "resolved" && (
                <button onClick={() => update(e, "resolved")}>Resolve</button>
              )}
            </div>
          </div>
        </article>
      ))}
    </div>
  ) : (
    <div className="g-empty">
      <ShieldCheck size={32} />
      <h3>No stored observations yet</h3>
      <p>
        Start monitoring to collect evidence. This empty history is not an
        assessment of safety.
      </p>
    </div>
  );
}
function System({ health }: { health: any }) {
  return (
    <section className="g-card">
      <div className="g-card-head">
        <div>
          <span className="g-eyebrow">COMPONENT HEALTH</span>
          <h2>Connected systems</h2>
        </div>
        <span className="g-tag">Independently checked</span>
      </div>
      <div className="g-health-grid">
        {[
          ["API", health?.api],
          ["Database", health?.database],
          ["Inference worker", health?.inference?.status],
          ["Vehicle GPS", health?.gps],
          ["Contact sensors", health?.sensors],
          ["GUARDIAN AI", health?.ai],
        ].map(([name, value]) => (
          <div key={name}>
            <span>{name}</span>
            <strong>{value || "Unavailable / checking"}</strong>
          </div>
        ))}
      </div>
      {health?.inference?.models && (
        <details>
          <summary>Model health</summary>
          {Object.entries(health.inference.models).map(
            ([name, m]: [string, any]) => (
              <p key={name} className="g-muted">
                {name}: {m.state} ·{" "}
                {m.classes?.join(", ") || m.required_classes?.join(", ")}{" "}
                {m.error || ""}
              </p>
            ),
          )}
          <p className="g-muted">
            Face landmarks: {health.inference.landmarks}
          </p>
        </details>
      )}
    </section>
  );
}
function Medical({ session, sessions }: { session: any; sessions: any[] }) {
  const [readings, setReadings] = useState<any[]>([]);
  const observed = session?.latest?.observed_at;
  useEffect(() => {
    if (!session) {
      setReadings([]);
      return;
    }
    let live = true;
    api(`/sessions/${session.id}/readings`)
      .then((r) => {
        if (live) setReadings(r);
      })
      .catch(() => {
        if (live) setReadings([]);
      });
    return () => {
      live = false;
    };
  }, [session?.id, Math.floor(Date.parse(observed || "") / 5000)]);
  const fresh =
    session?.health === "receiving" && Date.now() - Date.parse(observed) < 5000;
  const pulse = fresh ? session.latest?.pulse : null;
  const samples = pulse?.waveform || [];
  const trend = readings
    .filter((r) => r.result.pulse?.state === "estimate available")
    .map((r) => ({
      t: Date.parse(r.observed_at) / 1000,
      value: r.result.pulse.bpm,
    }));
  return (
    <section className="g-card">
      <div className="g-card-head">
        <div>
          <span className="g-eyebrow">PHYSIOLOGY / CAMERA ESTIMATE</span>
          <h2>Estimated pulse rate — camera rPPG</h2>
        </div>
        <span className="g-tag">{pulse?.state || "Sensor disconnected"}</span>
      </div>
      <div className="g-pulse">
        <strong>
          {pulse?.bpm ? `${pulse.bpm}` : "—"}
          <small>bpm · estimate</small>
        </strong>
        <div>
          <p>
            Signal quality:{" "}
            {pulse?.quality == null
              ? "unavailable"
              : `${(pulse.quality * 100).toFixed(0)}% spectral concentration`}
          </p>
          <p className="g-muted">
            {pulse?.reason ||
              "POS colour-signal processing · requires stable facial skin visibility"}
            <br />
            Last observation: {time(observed)} · {pulse?.samples || 0} valid
            samples
          </p>
        </div>
      </div>
      <div className="g-grid-two">
        <div>
          <h3>Measured optical waveform</h3>
          <Plot
            samples={samples}
            label="Camera optical waveform, relative amplitude"
          />
        </div>
        <div>
          <h3>Persisted pulse estimates</h3>
          <Plot samples={trend} label="Camera-estimated pulse trend, bpm" />
        </div>
      </div>
      <div className="g-metrics">
        {["SpO₂", "Temperature", "Blood pressure", "ECG", "Alcohol sensor"].map(
          (m) => (
            <div key={m}>
              <span>{m}</span>
              <strong>Sensor required</strong>
            </div>
          ),
        )}
      </div>
      <p className="g-notice">
        Camera rPPG is an experimental pulse estimate and cannot diagnose a
        heart attack. Accuracy has not been validated against a reference
        device. Ordinary RGB video cannot reliably measure excessive sweating in
        all conditions; no perspiration diagnosis is attempted.
      </p>
    </section>
  );
}
function Plot({
  samples,
  label,
}: {
  samples: { t: number; value: number }[];
  label: string;
}) {
  if (samples.length < 2)
    return (
      <div className="g-plot-empty">
        Acquiring usable samples. No waveform is fabricated.
      </div>
    );
  const min = Math.min(...samples.map((s) => s.value)),
    max = Math.max(...samples.map((s) => s.value));
  const x0 = samples[0].t,
    x1 = samples[samples.length - 1].t;
  return (
    <figure className="g-plot">
      <svg viewBox="0 0 600 140" role="img" aria-label={label}>
        <path
          d={samples
            .map(
              (s, i) =>
                `${i ? "L" : "M"} ${10 + (580 * (s.t - x0)) / Math.max(0.001, x1 - x0)} ${125 - (110 * (s.value - min)) / Math.max(0.001, max - min)}`,
            )
            .join(" ")}
          fill="none"
          stroke="#00897d"
          strokeWidth="2"
        />
      </svg>
      <figcaption>
        {label} · {min.toFixed(1)}–{max.toFixed(1)} ·{" "}
        {new Date(x0 * 1000).toLocaleTimeString()}–
        {new Date(x1 * 1000).toLocaleTimeString()}
      </figcaption>
    </figure>
  );
}
function History({
  snapshot,
  vehicle,
  refresh,
  analytics,
}: {
  snapshot: Snapshot;
  vehicle: string;
  refresh: () => void;
  analytics: boolean;
}) {
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState("");
  async function remove(id: string) {
    try {
      await api(`/sessions/${id}`, { method: "DELETE" });
      setDeleting("");
      refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function download() {
    const blob = new Blob(
      [
        JSON.stringify(
          { exported_at: new Date().toISOString(), vehicle, ...snapshot },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "guardian-evidence.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="g-card">
      <div className="g-card-head">
        <h2>{analytics ? "Evidence coverage" : "Recorded sessions"}</h2>
        <button onClick={download}>Export retained evidence</button>
      </div>
      {analytics && (
        <>
          <div className="g-metrics">
            <div>
              <span>Retained sessions (up to 100)</span>
              <strong>{snapshot.sessions.length}</strong>
            </div>
            <div>
              <span>Recent events (up to 500)</span>
              <strong>{snapshot.events.length}</strong>
            </div>
            <div>
              <span>Safety score</span>
              <strong>Insufficient validated evidence</strong>
            </div>
          </div>
          <p className="g-muted">
            Counts describe retained observations. They do not measure detector
            accuracy or establish that no hazards occurred. No distance, speed,
            or trip scores are invented.
          </p>
        </>
      )}
      {!snapshot.sessions.length && (
        <div className="g-empty">
          <FileClock size={32} />
          <h3>No monitoring sessions</h3>
          <p>History appears after a camera is started.</p>
        </div>
      )}
      {snapshot.sessions.map((s) => (
        <article key={s.id} className="g-session">
          <div>
            <strong>
              {s.kind} · {s.source}
            </strong>
            <p className="g-muted">
              {time(s.started_at)} → {s.ended_at ? time(s.ended_at) : s.health}{" "}
              · {s.id}
            </p>
            <p>
              Last frame {time(s.latest?.observed_at)} ·{" "}
              {s.latest
                ? `inference ${s.latest.inference_ms} ms / alert pipeline latency ${s.latest.latency_ms} ms`
                : "No processed frames"}
            </p>
          </div>
          <button disabled={!s.ended_at} onClick={() => setDeleting(s.id)}>
            Delete data
          </button>
          {deleting === s.id && (
            <div>
              <p>
                Delete this session and all its events and readings permanently?
              </p>
              <button onClick={() => void remove(s.id)}>
                Confirm deletion
              </button>
              <button onClick={() => setDeleting("")}>Cancel</button>
            </div>
          )}
        </article>
      ))}
      {error && (
        <p role="alert" className="g-error">
          {error}
        </p>
      )}
    </section>
  );
}
function Incident({
  vehicle,
  refresh,
  events,
}: {
  vehicle: string;
  refresh: () => void;
  events: SafetyEvent[];
}) {
  const [note, setNote] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <section className="g-card">
      <span className="g-eyebrow">MANUAL EVIDENCE</span>
      <h2>Post-accident incident report</h2>
      <p>
        No accident detector, contact sensor or emergency dispatch is connected.
        Impact time, speed and injury severity are unavailable unless separately
        recorded as evidence. Images cannot establish internal injuries.
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const result = await api(`/vehicles/${vehicle}/incident`, {
              method: "POST",
              body: JSON.stringify({ note }),
            });
            setNote("");
            setMessage(
              result.cooldown
                ? "A recent report already exists. Please wait 30 seconds."
                : "Manual incident saved. No call or message was sent.",
            );
            refresh();
          } catch (err) {
            setMessage((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Describe only what you observed
          <textarea
            value={note}
            minLength={5}
            maxLength={2000}
            required
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <button className="g-primary" disabled={busy}>
          {busy ? "Saving…" : "Record manual incident"}
        </button>
        <p role="status">{message}</p>
      </form>
      <h3>Recorded manual reports</h3>
      {events.length ? (
        events.map((e) => (
          <article className="g-session" key={e.id}>
            <strong>{time(e.observed_at)}</strong>
            <p>{String(e.measurements.note)}</p>
            <small>
              Source: user report · speed, injuries and dispatch not established
            </small>
          </article>
        ))
      ) : (
        <p className="g-muted">No incidents recorded.</p>
      )}
    </section>
  );
}
export function LoginPage({ register = false }: { register?: boolean }) {
  const router = useRouter();
  const [show, setShow] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <main className="g-login">
      <section className="g-login-visual">
        <Link href="/" className="g-brand">
          <span>
            <ShieldCheck size={28} />
          </span>
          <div>
            GUARDIAN<small>VEHICLE SAFETY INTELLIGENCE</small>
          </div>
        </Link>
        <div className="g-login-message">
          <span className="g-eyebrow">AWARENESS THAT TRAVELS WITH YOU</span>
          <h1>
            A clearer view.
            <br />A safer journey.
          </h1>
          <p>
            Bring driver awareness, road observations and camera pulse estimates
            into one private workspace.
          </p>
        </div>
        <div className="g-auto-scene" aria-hidden="true">
          <div className="g-orbit one" />
          <div className="g-orbit two" />
          <svg viewBox="0 0 600 300">
            <defs>
              <linearGradient id="body" x2="1" y2="1">
                <stop stopColor="#b6edee" />
                <stop offset=".45" stopColor="#477d98" />
                <stop offset="1" stopColor="#122f4c" />
              </linearGradient>
              <linearGradient id="glass" x2="1" y2="1">
                <stop stopColor="#0b1a2d" />
                <stop offset="1" stopColor="#409aaa" />
              </linearGradient>
            </defs>
            <ellipse
              cx="300"
              cy="243"
              rx="228"
              ry="27"
              fill="#000"
              opacity=".35"
            />
            <path
              d="M65 195 L100 153 186 133 240 77 386 69 470 124 536 149 551 207 500 225 117 231 60 215Z"
              fill="url(#body)"
              stroke="#a0d5e7"
              strokeWidth="2"
            />
            <path
              d="M205 135 250 86 377 80 449 126Z"
              fill="url(#glass)"
              stroke="#80a9bc"
              strokeWidth="3"
            />
            <path
              d="M320 83 320 133M461 137 480 206M200 146 217 208"
              stroke="#316078"
              strokeWidth="3"
            />
            <path
              d="M77 174 161 165 155 179 71 192M482 150 528 163 533 177 488 166"
              fill="#bcffed"
            />
            <path
              d="M238 143 451 135 453 198 238 210Z"
              fill="none"
              stroke="#3d6c84"
            />
            <ellipse
              cx="180"
              cy="219"
              rx="38"
              ry="42"
              fill="#0a1523"
              stroke="#628394"
              strokeWidth="6"
            />
            <ellipse cx="180" cy="219" rx="19" ry="24" fill="#6b9caf" />
            <ellipse
              cx="467"
              cy="204"
              rx="34"
              ry="38"
              fill="#0a1523"
              stroke="#628394"
              strokeWidth="6"
            />
            <ellipse cx="467" cy="204" rx="17" ry="21" fill="#6b9caf" />
          </svg>
          <span className="g-scene-shield">
            <ShieldCheck size={45} />
          </span>
        </div>
        <div className="g-login-proof">
          <span>
            <ShieldCheck size={17} /> Local camera processing
          </span>
          <span>
            <Activity size={17} /> Evidence-backed observations
          </span>
        </div>
      </section>
      <section className="g-login-form">
        <div>
          <span className="g-eyebrow">YOUR PRIVATE WORKSPACE</span>
          <h2>{register ? "Create your account" : "Welcome back"}</h2>
          <p className="g-muted">
            {register
              ? "Start with a secure account and your own vehicle workspace."
              : "Sign in to your monitoring sessions and saved evidence."}
          </p>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              setBusy(true);
              const form = new FormData(e.currentTarget);
              try {
                await api(`/auth/${register ? "register" : "login"}`, {
                  method: "POST",
                  body: JSON.stringify({
                    email: form.get("email"),
                    password: form.get("password"),
                    ...(register ? { name: form.get("name") } : {}),
                  }),
                });
                router.replace("/dashboard");
              } catch (err) {
                setError((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {register && (
              <label>
                Full name
                <input
                  name="name"
                  autoComplete="name"
                  required
                  maxLength={80}
                />
              </label>
            )}
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                placeholder="you@example.com"
              />
            </label>
            <label>
              Password
              <div className="g-password">
                <input
                  name="password"
                  type={show ? "text" : "password"}
                  autoComplete={register ? "new-password" : "current-password"}
                  minLength={10}
                  maxLength={128}
                  required
                  placeholder="At least 10 characters"
                />
                <button
                  type="button"
                  onClick={() => setShow(!show)}
                  aria-label={show ? "Hide password" : "Show password"}
                >
                  {show ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </label>
            {error && (
              <p className="g-error" role="alert">
                {error}
              </p>
            )}
            <button className="g-primary" disabled={busy}>
              {busy ? "Please wait…" : register ? "Create account" : "Sign in"}
              <ArrowRight size={18} />
            </button>
          </form>
          <p className="g-login-switch">
            {register ? "Already registered?" : "New to GUARDIAN?"}{" "}
            <Link href={register ? "/login" : "/register"}>
              {register ? "Sign in" : "Create account"}
            </Link>
          </p>
          <p className="g-muted g-fine">
            Monitoring starts only with your consent. No camera or location
            permission is requested during sign in.
          </p>
        </div>
      </section>
    </main>
  );
}
