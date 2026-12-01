# GUARDIAN verification checklist

10 November 2026, Asia/Kolkata. The latest repair and measured evidence are in [MONITORING_FIX.md](MONITORING_FIX.md). Models are described in [MODELS.md](MODELS.md).

## Passing checks

- Production frontend and backend build; all 18 pages and TypeScript checks.
- **20 JavaScript tests:** 13 authenticated API/integration tests and 7 launcher tests. Includes vehicle isolation, actual SQLite persistence, fixture-based Socket.IO delivery, deduplication, acknowledgements, reconnect/restart recovery, stale captures, GPS/routing semantics, immediate logout revocation, live calibration controls and safe duplicate startup.
- **26 Python tests:** calibration (including lower open-eye EAR), closed-eye calibration rejection, eye suspension/recalibration, action/hand/driver association, mounted/passenger phones, gesture/container negatives, stale object results, cached timestamps that cannot fulfil persistence alone, tracking, temporal blink/closure/pose rules and pulse signal processing.
- Actual API → actual Python model → stored readings: guided calibration, measured EAR, eye suspension and live recalibration pass with a labelled repeated public portrait fixture. Reported sample: 15.9 processed frames/s, 19.4 ms fast path, 30 ms capture-to-result latency; no false alerts in the short neutral fixture. This is not a human-motion accuracy study.
- Actual phone detector returns phone boxes on some labelled COCO128 examples; misses remain. This is a training-subset sanity check, not held-out accuracy. Cigarette/pothole checkpoints have verified compatible classes; loading alone does not validate positive video performance.
- Browser: real login, desktop/mobile dashboard/map, consent states, and visible automatic calibration controls inspected. No automated camera/location permission was granted. Backend events use bounded queues and authenticated vehicle rooms. No raw video retained.

## Feature status

| Feature | Status | Evidence / limit |
|---|---|---|
| Auth, vehicle isolation and persisted event lifecycle | Implemented and verified | API/database/socket tests; real browser login. |
| Launcher/duplicate conflicts | Implemented and verified | Preflight and ownership tests; real duplicate start left existing backend healthy. Ports released on shutdown; stale Windows locks recover. |
| Automatic eye/pose calibration and control flow | Implemented and verified on reference image | Real-service acquisition, EAR, suspension and recalibration verified. Human closure, occlusion, yawning and pose accuracy need video validation. |
| Driver temporal rules | Implemented; logic verified | Unit tests distinguish normal blink/brief movement from sustained measurements. No blanket real-driver accuracy claim. |
| Phone/cigarette/sharp-object support | Implemented; awaiting cabin validation | Compatible model files connected, driver-region spatial/temporal rules; some positive phone image output. Small/blurred/occluded objects can be missed. |
| Possible drinking observation | Implemented heuristic; awaiting validation | Container + visible hand + mouth + time. Dedicated trained action classifier missing; no alcohol claim. |
| Potholes/common road objects | Implemented; awaiting road-video validation | Actual compatible pothole and COCO checkpoints loaded; track/persistence integration. No path, distance/TTC or stopped-vehicle assertion. |
| Camera rPPG | Implemented; awaiting reference-device validation | Real POS/quality processing and synthetic recovery/rejection tests. No clinical accuracy/diagnosis claim. |
| Contact medical sensors/breathalyser | Blocked by hardware and protocol adapters | Sensor-required states; no fake readings. |
| GPS and real routing | Implemented; awaiting device/provider validation | Token-protected GPS and OSRM adapter tested with labelled fixtures. No actual GPS/routing provider configured. Browser location remains explicitly separate. |
| Manual incident/triage | Implemented and verified for persistence | User-reported incident source; no invented speed/injuries/dispatch. |
| Crash detection, automatic dispatch, GUARDIAN AI | Blocked by validated evidence/provider adapters | Unavailable states; no external video or unconfigured calls/messages. |
| Retention/export/deletion | Implemented; access/deletion verified | Session data cascade; retention schedule and authenticated exports. Deployment filesystem/backups need their own controls. |

## Real-input validation still required

Test actual camera permission denial/disconnection/reconnection; no face; sunglasses/masks/occlusion; low light/glare/blur; multiple occupants/partial cabin; brief and prolonged eye/head movements; phones in hands and on mounts; passenger actions; cigarettes/containers/sharp objects and negative examples; potholes, pedestrians, road negatives and weather; rPPG against a synchronized contact reference across motion and skin tones; true GPS/routing outages; simultaneous-camera saturation; long sessions; keyboard/screen-reader/audio/reduced-motion behaviour.

A feature is not verified merely because an endpoint or UI card exists. Every accuracy claim needs representative independently labelled data and measured results. Missing/old observations never mean safe.
