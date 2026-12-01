# GUARDIAN — vehicle safety intelligence

A local monitoring application using the existing Next.js / React frontend, Express / Socket.IO backend and Python inference stack. Operational pages use authenticated, persisted observations. Random readings, scenario timers, guest authentication, simulated emergency dispatch and demo medical results have been removed.

## Start on Windows (PowerShell)

Prerequisites: Node.js 24+, Python 3.10 or 3.11, a browser with camera support, and internet access for dependency installation and real map tiles. PostgreSQL and Redis are not required for the operational local application.

From the project root:

```powershell
npm install
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r ai-services/requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\Activate.ps1
npm run dev
```

If PowerShell activation is restricted, use the virtual environment's `Scripts` directory on PATH in the current shell, without changing system execution policy:

```powershell
$env:PATH = "$(Get-Location)\.venv\Scripts;$env:PATH"
npm run dev
```

Open **http://127.0.0.1:3000/login** and create an account. The launcher starts the frontend on 3000, authenticated API on 4000, and local inference on 8101. Use the same hostname consistently: browser cookies and CORS deliberately enforce the configured origin. `npm run dev` creates an ephemeral internal service token when INFERENCE_TOKEN is blank. A manual multi-process setup must give the API and Python worker the same nonempty token.

The first backend startup automatically applies `backend/migrations/001_operational.sql` to `data/guardian.sqlite`. Existing PostgreSQL/Prisma models remain in `backend/prisma/schema.prisma` for reference; existing PostgreSQL records are **not** silently imported or changed. SQLite is the application's operational database. The database and credentials are ignored by Git.

Go to Driver awareness or Road intelligence, select a camera, configure the driver seat region if needed, consent, and start monitoring. No camera, audio or location permission is requested during login. Browser audio requires **Enable audio alerts**. Leaving a monitoring page stops that page's camera. Cabin and road sources have independent sessions; use separate physical cameras for simultaneous views. No remote RTSP ingest adapter is included.

## Starting, stopping and port conflicts

Run `npm run dev` once from the project root. Keep that terminal open and open `http://127.0.0.1:3000` in your browser. Frontend port 3000 calls backend port 4000, and the backend calls the protected AI service on 8101. You do not need to open backend/AI browser tabs or run three separate commands.

- A second `npm run dev` detects the existing project launcher and prints the existing URL. It does not start duplicate services or disturb active monitoring sessions.
- The launcher checks all three ports before starting services. If another app occupies a port, it names that service/port and exits cleanly without killing existing processes or starting a partial instance.
- Press **Ctrl+C**, or type **q** and Enter, in the original startup terminal to stop all GUARDIAN child processes. Normal launcher shutdown releases its lock; if Windows terminates it abruptly, the next startup recovers the dead-process lock automatically. Afterwards `npm run dev` can start them again.
- An abandoned lock is recovered when its owning process no longer exists. Existing unrelated listeners are never automatically terminated.
- If a service crashes during startup, the launcher stops its remaining children. The backend also reports a clear port conflict if it is launched directly. A failed duplicate backend startup cannot mark the running instance's sessions stopped.

## Current monitoring (v2)

Start the camera with consent, look straight with open eyes and stay still for **3 seconds**. The page shows calibration progress and learns the driver's open-eye EAR and neutral pose. When it says **Drowsiness monitoring active**, continuous closure beyond the configured threshold (default 2 seconds) can create a persisted possible-drowsiness event. Blink counts/PERCLOS require observation coverage; blink timing is suspended below 10 processed frames/s. Use **Recalibrate** live if the camera position changes. The visible **sunglasses / eyes obscured** control suspends eye assessment immediately.

Model files are now discovered from their actual existing locations:

- `ai-services/guardian/models/phone-coco-yolo11s.pt`: official larger Ultralytics YOLO11s COCO detector, downloaded during this fix because the old tiny detector missed the positive phone fixtures. It supports phone/person/container/knife/scissors **objects**, not a trained phone-use or drinking-action classifier. `PHONE_MODEL_PATH` overrides it. Without the larger file, the existing `ai-services/driver-monitoring/models/phone-best.pt` is used.
- `ai-services/driver-monitoring/models/smoking-best.pt`: existing cigarette checkpoint, loaded automatically. Possible-smoking rules require a stable cigarette near the driver's mouth, not a hand gesture alone.
- `ai-services/hazard-detection/models/best.pt`: existing checkpoint with a verified `pothole` class, loaded automatically.
- `ai-services/guardian/models/face_landmarker.task` and `hand_landmarker.task`: existing MediaPipe task binaries copied locally from the second workspace. They are ignored by Git and must be supplied when cloning elsewhere.
- `yolov8n.pt`: existing common road-object detector.

The phone detector runs at higher resolution with bounded region refinement. Phone interaction requires driver-seat association plus hand overlap or side-of-head proximity over time; a mounted phone alone is not called phone use. Small, blurred, turned-away and occluded phones can still be missed. The UI shows phone visibility and temporal validation before an alert. Hold a clearly visible phone for several seconds when testing while stationary; tracking warmup precedes the 2-second persistence rule.

Object/hand processing has a separate bounded worker. The heavier cigarette model is interleaved rather than blocking every eye frame. CPU threads are bounded with INFERENCE_THREADS (default 2). Measurements stream directly over Socket.IO; historical readings are sampled at 2 Hz while events retain exact evidence times. Eye landmarks and object boxes are rendered only on their matching captured frame; the object/cigarette views have independent timestamps.

Container + hand + mouth observations are labelled **possible drinking action**, an explicit geometric/temporal heuristic with unknown contents. Dedicated drinking-action and debris models remain optional and unavailable until configured. No alcohol reading, diagnosis or criminal intent is inferred.

See [current monitoring fixes and measured verification](docs/MONITORING_FIX.md), [model cards](docs/MODELS.md), and [verification checklist](docs/VERIFICATION.md). Automatic eyewear rejection and real-driver accuracy remain unvalidated; use the visible suspension control when eyes are obscured.

## Commands

```powershell
npm run build
npm test
npm run test:python
python scripts/smoke_inference.py --api http://127.0.0.1:4000
python scripts/smoke_objects.py
```

The smoke test creates a test-only account, submits explicitly synthetic black frames through the real API and inference worker, verifies no pulse or safe assessment is fabricated, and deletes that test session's events/readings. It leaves the test-only account in the local database. It never opens a camera. The integration suite uses a separate temporary SQLite database and an explicitly labelled inference/routing fixture; it removes that database afterwards.

For an explicitly recorded evaluation clip (kept separate from live operation):

```powershell
python scripts/evaluate_clip.py C:\evaluation\labelled-cabin.mp4 --kind cabin --output .runtime\cabin-evaluation.json
python scripts/evaluate_clip.py C:\evaluation\labelled-road.mp4 --kind road --output .runtime\road-evaluation.json
```

Offline replay writes timestamped measurements and detections only. It does not put replay events into live history. The evaluator uses guided calibration from an initial stable open-eye clip segment. Ensure that segment is correctly labelled and that the seat/camera geometry is appropriate; an incorrect reference is not a valid calibration. Uncalibrated outputs must not be used to claim the feature works. Compare against independently labelled clips and a contact pulse reference before reporting accuracy.

`npm start` uses the production frontend and compiled backend after `npm run build`; it sets secure cookies. Production requires HTTPS, a matching FRONTEND_ORIGIN and a public API URL provided **at build time**, a persistent SQLITE_PATH, explicit INFERENCE_TOKEN, a TLS reverse proxy with WebSocket forwarding, and suitable filesystem access controls. This delivery is verified as a single-machine local deployment, not a multi-worker distributed service. Bindings stay on loopback; configure a trusted proxy rather than exposing camera inference directly.

## Evidence flow and engineering

Browser camera → timestamped JPEG → authenticated session API → bounded latest-frame mailbox → Python inference → temporal validation → SQLite event/readings transaction → Socket.IO vehicle room → frontend acknowledgement/resolution.

Only the local worker creates detection events. A manual incident is an explicit user report. Unauthenticated demo and legacy fake-data endpoints no longer return operational data. Sessions, readings, events, browser/vehicle positions, acknowledgements and auth sessions survive restarts. Restart marks previously running captures stopped. Socket reconnection reloads the retained database snapshot; cursor recovery is also available through `GET /api/vehicles/:id/events?after=<sequence>`. Normal snapshots show up to 500 recent retained events, with an accurate active count across all retained events, and up to 100 sessions.

One job executes at a time; each session has one replaceable pending frame, at most eight pending sessions globally and four active sessions per vehicle. No growing FIFO video backlog is created. Frames older than five seconds, out-of-order completed timestamps and late results are rejected. Session health becomes stale after five seconds without a result. The browser samples at approximately 13 fps, subject to device/worker capacity; rPPG rejects windows below 10 valid frames/s. Per-result inference time, queue wait, capture-to-result latency and processed frame rate are reported, not promised.

Tracking is session-scoped, same-class IoU association with three-hit stabilization and a three-second object-track expiry. Cached phone/object observations expire after two seconds, cigarette observations after 2.5 seconds; their actual capture timestamps are retained. It is not facial recognition. Driver selection requires exactly one face in the normalized configured seat rectangle. Face processing crops to that region and uses at most two face candidates to detect ambiguity. Occupant counts describe visible stable person tracks, with a seven-sample median; this can undercount occluded passengers. Observed seat occupancy accumulates only while driver-region person and face evidence are present, with gaps no larger than 0.5 seconds; a 45-minute continuous observation rule supports a break reminder. It is not proof of uninterrupted sitting outside camera coverage.

Events store IDs, source/session/vehicle, observation/creation timestamps, severity, rule, rule version, meaningful confidence when supplied, measurements, status, detection boxes/model fingerprints and timestamp evidence. Raw frames/video/audio are **not** stored. No public evidence URLs exist. There is a 30-second per-source/session/type event cooldown; acknowledgements and resolutions persist. Repeated reports inside the cooldown are suppressed, not counted as independent events.

## Maps, GPS and routing

The map uses MapLibre GL with OpenFreeMap real vector tiles, attribution, streets, zoom, rotation, fullscreen, style selection and height extrusions at zoom 14+ where data exist. Its lifetime is independent of dashboard polling. The worker is copied from the installed package into `frontend/public/vendor` at development/build time to support Next.js. Browser-device location is opt-in and is never reclassified as vehicle GPS.

To connect a real GPS adapter, get your vehicle ID from authenticated `GET /api/vehicles` or an evidence export, set GPS_VEHICLE_ID and a strong GPS_INGEST_TOKEN in `.env`, restart, and have the trusted adapter post:

```http
POST /api/integrations/gps
X-Integration-Token: <server-side configured token>
Content-Type: application/json

{"latitude":<measured latitude>,"longitude":<measured longitude>,"accuracy":<metres>,"observed_at":"<UTC ISO timestamp>","heading":<degrees or null>,"speed_mps":<measured metres/second or null>}
```

This is a payload shape, not fabricated telemetry. Timestamp tolerance is ten seconds. Positions must arrive in order. Heading/speed are optional. Road events can reference only an available **preceding** vehicle GPS sample within ten seconds, including its accuracy. That position is labelled the observing vehicle position; hazard position is unknown. Browser positions are not used to place hazards.

Set ROUTING_URL to a trusted OSRM-compatible `/route/v1/driving` endpoint, then enter a real destination using the map's route controls. Routing requires fresh configured vehicle GPS; coordinates go to that explicitly configured provider. No default invented route or emergency markers are shown. Missing GPS, provider failures and stale positions are exposed.

## Medical and emergency boundaries

The POS camera-rPPG research module uses forehead/cheek polygons, skin masking, timestamp resampling, motion/brightness checks, a minimum 180 samples and 18 seconds, sliding 1.6-second projections, detrending, 0.7–3 Hz filtering and spectral-concentration quality rejection. Rolling history is 25 seconds. The quality number is a signal heuristic, **not** clinical confidence or accuracy. Physiological-anomaly persistence defaults to 15 seconds beyond the session-configured limits, only with quality-accepted estimates. Session API config supports pulse_low, pulse_high and pulse_anomaly_seconds (10–120 seconds); the current camera form uses the documented defaults. Overlapping windows are not independent measurements.

It does not produce SpO₂, ECG, temperature, blood pressure, alcohol or stress readings. Contact-sensor and dispatch adapters are absent. RGB video cannot reliably quantify excessive sweating in all conditions. No heart-attack diagnosis, injury inference, criminal-intent inference or emergency dispatch is performed. A bottle is not alcohol evidence. Action classes require task-specific models and persistence. Road alerts contain no distance/TTC or lane-path claim without calibration and a supported model.

## Privacy and retention

Local inference frames are memory-only. The frontend keeps a bounded short-lived buffer to match displayed frames with detections. Event/readings/location retention defaults to seven days; configure RETENTION_DAYS (1–365). Cleanup runs at startup, hourly and on snapshot reads. Per-session deletion cascades through its events/readings; separate vehicle location logs expire through the retention policy. Exports are private authenticated snapshots downloaded only on user action. GUARDIAN AI is unavailable and no video is sent to an external AI service.

See [verification results and feature checklist](docs/VERIFICATION.md) for what is actually verified and what remains blocked or unvalidated.
