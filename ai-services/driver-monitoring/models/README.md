# Driver behavior model weights

- `phone-best.pt`: Official Ultralytics YOLO11n pretrained COCO model from [Ultralytics assets](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11n.pt). GUARDIAN filters for the COCO `cell phone` class. Review Ultralytics' [license terms](https://github.com/ultralytics/ultralytics/blob/main/LICENSE) before redistribution or commercial use.
- `smoking-best.pt`: YOLOv11 cigarette detector from [HEIher/smoking-detection](https://huggingface.co/HEIher/smoking-detection), licensed MIT by its model card. The published model card reports 85.62% precision, 76.92% recall, and 82.90% mAP@0.5 on its custom dataset. Performance on an in-car driver camera may differ.

Both are third-party checkpoints. They identify objects, not intent or confirmed behavior. GUARDIAN requires two consecutive positive frames, and only reports possible phone/cigarette presence. Alerts are advisory and must not be treated as guaranteed detection.
