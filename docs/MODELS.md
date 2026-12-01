# GUARDIAN model cards — monitoring v2

The service loads local checkpoints only. File existence and class checks do not establish accuracy. Current behaviour and test results are described in [MONITORING_FIX.md](MONITORING_FIX.md).

| Component | Checkpoint / method | Supported evidence | Status and limits |
|---|---|---|---|
| Driver face and eyes | `guardian/models/face_landmarker.task`, MediaPipe | Face landmarks, EAR, mouth ratio, relative geometric pose | Loads; actual-image calibration/EAR verified. Automatic 3-second baseline; sunglasses/occlusion require suspension. Blink/PERCLOS need sampling/coverage. Human closed-eye and in-vehicle accuracy still need labelled video. |
| Driver hands | `guardian/models/hand_landmarker.task`, MediaPipe | Visible hand landmarks for driver/object association | Loads; actual image hand output exercised. Occluded hands may be missed. No identity recognition. |
| Phone / cabin objects | `guardian/models/phone-coco-yolo11s.pt`, official YOLO11s COCO; fallback existing `driver-monitoring/models/phone-best.pt` YOLO11n COCO | Person, cell phone, bottle, cup, wine glass, knife, scissors | Higher-resolution phone inference and bounded region refinement. Phone object + driver hand/head relationship + tracked temporal evidence yields **possible phone use**, not intent. Some labelled small phones are still missed. Generic object labels are not trained action classes. |
| Cigarette | Existing `driver-monitoring/models/smoking-best.pt`, class `cigarette` | Cigarette detection near the driver's mouth | Checkpoint/class load verified; possible-smoking rule combines location/tracking/time. No gesture-only smoking inference. In-cabin positive accuracy unvalidated. |
| Potholes | Existing `hazard-detection/models/best.pt`, class `pothole` | Pothole boxes with tracking | Checkpoint/class load verified. Training dataset provenance and held-out road results not supplied. No generic-class substitution, depth or exact distance. |
| Common road objects | `yolov8n.pt`, supplied COCO checkpoint | Person, bicycle, car, motorcycle, bus, truck, selected animals | Object/tracker smoke tested on bundled static examples. Bicycle is not automatically classified as a cyclist; vehicle is not automatically stopped. Path relevance unknown. |
| Possible drinking | Container detector + hand/face geometry + time | Tracked held container near mouth | Explicit heuristic. Contents unknown. The dedicated DRINKING_MODEL_PATH action classifier is absent. No alcohol content inference. |
| Sharp objects | COCO knife/scissors classes, optional dedicated SHARP_OBJECT_MODEL_PATH | Possible supported object class in configured driver region | Generic detector limitations apply; no criminal intent or guaranteed sharp-object coverage. Dedicated cabin-trained weights/validation are not supplied. |
| Pulse | POS-inspired rPPG (`rppg.py`) | Estimated optical pulse and waveform under quality checks | Synthetic 72 bpm signal test and unavailable/poor-signal tests pass. No reference-device or clinical accuracy validation. No SpO₂, ECG, blood pressure or diagnosis. |

Default discovery preserves existing files. Environment variables can override each path. A missing/incompatible configured file reports unavailable instead of downloading or substituting silently. A compatible loaded model is always shown as awaiting camera validation. Model fingerprints are included in health/detection evidence.

## Detection and timing rules

- Exactly one face in the configured driver region is required for driver eye/pose metrics. Multiple faces suspend that assessment. Person tracks describe visible occupants only; occlusion and incomplete cabin views can undercount.
- Automatic calibration needs at least 12 usable open-eye samples spanning 3 seconds with stable pose. Blendshape/geometry checks reject closed-eye calibration samples. EAR threshold is 72% of the 70th percentile open-eye baseline, bounded to 0.07–0.30. Neutral pitch/yaw are learned from the same samples.
- Continuous eye closure below that threshold for 2 seconds (configurable 1–5 seconds) can produce possible drowsiness. Hysteresis reduces flicker. Normal blinks do not meet the long-closure rule.
- Blink duration is a closed→open interval of 0.06–0.6 seconds. Precise blink outputs are suppressed below 10 processed frames/s or with unavailable eyes. PERCLOS uses closed valid-eye time / valid-eye time in a 60-second window, requiring 30 valid seconds. Unknown observations do not count as normal/open eyes.
- Calibrated sustained relative head turn >30° or head-down pitch >20° lasts 3 seconds; brief mirror checks do not meet the rule. Turned-away/obscured eyes suspend eye metrics. A mouth-opening ratio sustained for 2 seconds is a supporting yawn signal, not a fatigue diagnosis.
- Object tracks require at least 3 matching detections. Driver-region activity also needs 2 seconds of supporting **object-capture timestamps**; repeatedly reading one cached detection cannot advance that timer. Phone use needs a visible trained phone class and hand overlap or side-of-head proximity. A mounted phone alone is not phone use.
- Cigarette and phone jobs are interleaved in one bounded worker, separate from face/eye measurements. Object tracks expire after 3 seconds; cached phone/object evidence after 2 seconds, cigarette evidence after 2.5 seconds. Evidence timestamps identify the actual object frame, independent of the faster driver frame.
- Road events require a stable track observed across at least a second; position is at most the accurately timestamped observing vehicle GPS, never an invented exact hazard location. Distance, TTC, drivable path and stopped-vehicle classifiers remain unavailable.
- Pulse acquisition needs at least 180 valid samples and 18 seconds, with >=10 valid frames/s, stable skin regions and acceptable spectral quality. Threshold anomalies require configured persistence; overlapping windows are not independent measurements.

## Training and evaluation still needed

Use licensed, consented recordings representative of the installed camera, lighting, occlusion, weather, seat positions and demographics. Keep train/test splits separate by person, trip, vehicle and recording; adjacent frames must not leak across splits. Include passengers, mounted phones, objects at rest, gestures, ordinary blinks, mirror checks, shadows/manholes and other hard negatives.

For custom YOLO object/action-region datasets, train from a local compatible checkpoint and validate on an independently held-out dataset:

```powershell
yolo detect train model=C:\models\local-base.pt data=C:\datasets\task\data.yaml epochs=100 imgsz=640 project=.runtime\training
yolo detect val model=.runtime\training\train\weights\best.pt data=C:\datasets\task\heldout.yaml split=test
```

Record per-class precision/recall/mAP, action false alerts/hour and missed episodes, tracking/count errors, source coverage, and capture-to-alert latency. A generic object model must not be relabelled as a trained action classifier. A different video action network needs a suitable adapter. Validate rPPG against a synchronized contact reference and report error plus accepted-data coverage; no synthetic test establishes human accuracy.

## Sources

- [MediaPipe Face Landmarker Python](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker/python)
- [Official larger phone/general-object checkpoint](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s.pt)
- [Existing cigarette model card](https://huggingface.co/HEIher/smoking-detection); its published metrics are not GUARDIAN in-cabin results.
- [Ultralytics prediction options](https://docs.ultralytics.com/modes/predict/), [training](https://docs.ultralytics.com/modes/train/) and [validation](https://docs.ultralytics.com/modes/val/)
- [Wang et al., Algorithmic Principles of Remote PPG](https://research.tue.nl/en/publications/algorithmic-principles-of-remote-ppg/)
