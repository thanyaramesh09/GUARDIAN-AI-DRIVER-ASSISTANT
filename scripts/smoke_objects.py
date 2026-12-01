"""Bundled-image object/tracking smoke; not a live camera or held-out accuracy test."""
import os,sys,time,json
from pathlib import Path
root=Path(__file__).resolve().parents[1];os.environ.setdefault('YOLO_CONFIG_DIR',str(root/'.runtime/ultralytics'));sys.path.insert(0,str(root/'ai-services/guardian'))
import cv2,numpy as np,ultralytics
from object_worker import analyze,model_status
from temporal import Tracker
image=cv2.imread(str(Path(ultralytics.__file__).parent/'assets/bus.jpg'))
if image is None:raise SystemExit('Bundled image unavailable')
image=cv2.resize(image,(480,640));tracker=Tracker(max_age=3);cost=[]
for i in range(8):
 start=time.perf_counter();packet=analyze(image,'road',i*.2);boxes=tracker.update(packet['boxes'],i*.2);cost.append((time.perf_counter()-start)*1000)
labels=sorted({b['label'] for b in boxes});assert 'person' in labels and 'bus' in labels,labels
print(json.dumps({'source':'Bundled bus.jpg repeated for model/tracker smoke; not video accuracy','labels':labels,'detections':len(boxes),'stable_tracks':sum(b['stable'] for b in boxes),'processing_ms_mean':round(float(np.mean(cost)),1),'processing_ms_p95':round(float(np.percentile(cost,95)),1),'pothole_state':model_status['pothole']['state'],'distance':'unavailable'},indent=2))
