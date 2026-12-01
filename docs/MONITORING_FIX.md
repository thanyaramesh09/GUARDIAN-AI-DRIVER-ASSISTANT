# Monitoring repair — 10 November 2026

The reported screenshot showed a connected camera and face landmarks, but EAR/PERCLOS/eye closure were unavailable and processing ran at 2.84 fps.

## Causes and changes

1. Eye assessment was disabled behind `eyes_validated=false` inside a collapsed manual-calibration panel. It is replaced by visible, automatic 3-second open-eye/neutral-pose calibration, a progress bar, a learned EAR threshold, live recalibration, and an immediate eye-obscuration control. Manual verified thresholds remain an advanced option.
2. The running service was not discovering compatible checkpoint files already present in the legacy model directories. Phone, cigarette and pothole files are now loaded and class-checked from their real paths. Model errors appear in health/UI rather than being silently ignored.
3. Generic object inference was on the same serial path as every eye frame. It now uses one separate bounded worker; the cigarette job is interleaved with phone jobs. Thread counts and frame queues are bounded. RPPG appends actual colour samples every usable frame but computes the full POS spectrum at most once per second.
4. The previous 320-pixel tiny COCO detector missed all five selected phone-positive COCO128 images in the first smoke. An official larger YOLO11s checkpoint, 640-pixel phone inference and bounded region refinement produced phone detections in some of those examples. This is improved class support, not a claim that every visible phone is recognized.
5. Frontend readings used to wait for repeated full snapshot fetches. They now stream directly to the camera component. Historical waveform downloads are throttled; history is sampled at 2 Hz, while every processed measurement is streamed and all accepted events are persisted.
6. Activity cards show actual observations, supporting duration, object confidence, and rules. Visual/audio notifications come from persisted backend events. Audio requires the explicit button. Timestamp-matched driver/object/cigarette views expose actual model output rather than hiding all boxes when an asynchronous result belongs to an older frame.

## Verification performed

- Production frontend/backend build passed.
- 20 JavaScript tests passed, including access-isolated live recalibration and eye-obscuration controls.
- 26 Python tests cover calibration, naturally lower open-eye EAR, closed-eye calibration rejection, missing/obscured eyes, phone/hand association, mounted phones, passengers, gesture/container negatives, stale objects, cached object timestamps that cannot fulfil persistence alone, tracking, temporal rules and rPPG.
- Actual API → actual Python models → persisted readings: a labelled repeated public face image calibrated automatically, produced EAR **0.198**, a learned closed threshold **0.143**, **15.9 processed frames/s**, **19.4 ms fast-path** and **30 ms end-to-end latency** in the reported sample. The eye-obscuration patch suspended EAR and the live recalibration patch reset acquisition. No false events occurred in that short neutral-image test.
- Separate repeated-portrait benchmark under concurrent model work: **12.91 fps**, mean fast-path **50.8 ms**, p95 **73.9 ms**. This uses a still image, not real motion or a clinical/reference validation.
- Five selected COCO128 images were examined because they carry cell-phone labels. The larger model/region-refinement smoke produced raw phone predictions in two images; some labelled phones were still missed, and duplicate/incorrect boxes are possible. These are COCO training-subset sanity checks, not held-out precision/recall results or in-cabin accuracy. A specific missed phone needs a representative clip or a better task-specific dataset/checkpoint, not invented detections.
- Face, hand, phone, cigarette and pothole checkpoint loading verified. Cigarette/pothole positive video accuracy has not been established by loading the files.

Reproduce the real-service calibration check after starting GUARDIAN:

```powershell
python scripts/verify_monitoring.py --api http://127.0.0.1:4000 --image C:\evaluation\unobscured-open-eye-face.jpg
```

It creates a private labelled evaluation session and deletes its readings/events afterwards. Do not pass a closed-eye image as an open-eye calibration reference. The script tests a pipeline; it does not validate driving safety. Test source imagery used here: [Google's Face Landmarker test](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/tasks/python/test/vision/face_landmarker_test.py) and [Ultralytics COCO128](https://docs.ultralytics.com/datasets/detect/coco128/).

## Using the repaired camera page

1. Start GUARDIAN once. If an older process is still running, restart it once so Python loads the changed pipeline/checkpoints; refreshing the webpage alone cannot reload an already running Python model service.
2. Open Driver awareness. Enable consent and select **Start monitoring**. Keep the whole face in view, eyes open and head still for the guided 3 seconds. Multiple faces in the driver region require a narrower seat rectangle.
3. Wait for **Drowsiness monitoring active**. While stationary, sustained eye closure beyond 2 seconds should exercise the measured closure rule. Normal blinking does not meet it. Real-camera confirmation remains necessary.
4. Enable audio explicitly. When a real backend event is created, the warning panel shows the event ID, evidence rule and observation timestamp.
5. To test phones, keep the actual phone visible near the driver's head or in a visible hand for several seconds. A phone class, correct driver association, track stabilization and persistence are all required. View the actual phone/cigarette inference frame and confidence if a detection is missing.
6. Camera rPPG needs at least 18 seconds, 180 valid skin samples, adequate frame rate, stable light and low motion. Motion/lighting/skin-mask/low-rate rejection is explained in the UI. It cannot manufacture SpO₂, temperature, ECG or a heart-attack diagnosis.

## Checkpoint sources and limits

- Larger phone/general-object model: [official Ultralytics YOLO11s weights](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s.pt), COCO object vocabulary, local `phone-coco-yolo11s.pt`. Existing tiny phone checkpoint is preserved.
- Existing cigarette model: [HEIher/smoking-detection](https://huggingface.co/HEIher/smoking-detection), class `cigarette`; mouth proximity and time are GUARDIAN rules, not a trained smoking-action claim.
- Existing pothole checkpoint: local `ai-services/hazard-detection/models/best.pt`, class `pothole`; training dataset provenance/held-out road validation was not supplied.
- Face and hands: local MediaPipe task binaries. No facial identity recognition.

Dedicated drinking-action, lane/path/depth/TTC, contact medical sensors, emergency dispatch and AI integrations remain separately identified limitations. Real motion, occlusion, sunglasses, low light and actual in-vehicle accuracy require representative labelled videos and reference measurements. Ordinary RGB images do not establish alcohol content, criminal intent or medical diagnoses.
