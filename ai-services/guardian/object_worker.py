"""One bounded object/hand worker, separate from per-frame eye measurements."""
import hashlib
import os
import time
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import cv2
import numpy as np
import torch
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parents[2]
torch.set_num_threads(max(1,min(4,int(os.getenv('INFERENCE_THREADS','2')))))
try: torch.set_num_interop_threads(1)
except RuntimeError: pass
cv2.setNumThreads(1)

COMMON = {'person','bicycle','car','motorcycle','bus','truck','dog','cat','cow','horse','sheep','bird'}
CABIN = {'person','cell phone','mobile phone','phone use','using phone','bottle','cup','wine glass','knife','scissors'}
SPECS = {
    'objects': (os.getenv('OBJECT_MODEL_PATH') or str(ROOT/'yolov8n.pt'), COMMON),
    'phone': (os.getenv('PHONE_MODEL_PATH') or str((Path(__file__).parent/'models/phone-coco-yolo11s.pt') if (Path(__file__).parent/'models/phone-coco-yolo11s.pt').is_file() else ROOT/'ai-services/driver-monitoring/models/phone-best.pt'), CABIN),
    'smoking': (os.getenv('SMOKING_MODEL_PATH') or str(ROOT/'ai-services/driver-monitoring/models/smoking-best.pt'), {'cigarette','smoking','smoking action'}),
    'pothole': (os.getenv('POTHOLE_MODEL_PATH') or str(ROOT/'ai-services/hazard-detection/models/best.pt'), {'pothole'}),
    'drinking': (os.getenv('DRINKING_MODEL_PATH',''), {'drinking','drinking action'}),
    'sharp': (os.getenv('SHARP_OBJECT_MODEL_PATH',''), {'knife','scissors','blade'}),
    'obstacle': (os.getenv('OBSTACLE_MODEL_PATH',''), {'debris','obstacle'}),
}
models, model_status = {}, {}
for name,(path,allowed) in SPECS.items():
    model_status[name] = {'state':'model unavailable','required_classes':sorted(allowed)}
    if not path or not Path(path).is_file(): continue
    try:
        model=YOLO(path)
        supported={str(v).lower().replace('_',' ') for v in model.names.values()} & allowed
        if name=='phone' and not supported.intersection({'cell phone','mobile phone','phone use','using phone'}): raise ValueError('Checkpoint has no phone class')
        if not supported: raise ValueError('Checkpoint has no required class')
        models[name]=model
        model_status[name]={'state':'loaded; camera validation pending','classes':sorted(supported),'checkpoint':Path(path).name,'sha256':hashlib.sha256(Path(path).read_bytes()).hexdigest()[:16]}
        # Warm up kernels before reporting the worker ready, not on a driver's first frame.
        model.predict(np.zeros((320,320,3),np.uint8),imgsz=320,verbose=False,device='cpu')
    except Exception as exc:
        models.pop(name,None)
        model_status[name]={'state':'model unavailable','error':str(exc),'required_classes':sorted(allowed)}

hand_marker=None
hand_status='model unavailable'
try:
    import mediapipe as mp
    from mediapipe.tasks import python
    from mediapipe.tasks.python import vision
    hand_path=os.getenv('HAND_LANDMARKER_PATH') or str(Path(__file__).parent/'models/hand_landmarker.task')
    if Path(hand_path).is_file():
        hand_marker=vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(base_options=python.BaseOptions(model_asset_path=hand_path),num_hands=4,min_hand_detection_confidence=.5,min_hand_presence_confidence=.5))
        hand_status='loaded'
except Exception as exc: hand_status=f'model unavailable: {exc}'

def capabilities():
    labels=set(model_status.get('phone',{}).get('classes',[]))
    if 'phone' not in models: labels=set(model_status.get('objects',{}).get('classes',[]))
    return {'phone':bool(labels & {'cell phone','mobile phone','phone use','using phone'}), 'smoking':'smoking' in models,
            'containers':bool(labels & {'cup','bottle','wine glass'}) and hand_marker is not None,
            'sharp':bool(labels & {'knife','scissors'}) or 'sharp' in models,'drinking_action_model':'drinking' in models}

def detected(image,kind,hands=None):
    output=[]
    selected=['objects','pothole','obstacle'] if kind=='road' else ['smoking'] if kind=='smoking' else ['phone' if 'phone' in models else 'objects','sharp','drinking']
    for name in selected:
        if name not in models: continue
        model=models[name]
        allowed=SPECS[name][1] if not (kind=='cabin' and name=='objects') else CABIN
        # Filter outputs at inference time; use a lower object threshold for small phones/cigarettes.
        classes=[i for i,label in model.names.items() if str(label).lower().replace('_',' ') in allowed]
        threshold=.25 if name=='phone' else .35 if name=='smoking' else .4
        prediction=model.predict(image,imgsz=640 if name=='phone' else 416 if name=='smoking' else 320,conf=threshold,classes=classes,verbose=False,max_det=20,device='cpu')[0]
        for box in prediction.boxes:
            label=str(model.names[int(box.cls[0])]).lower().replace('_',' ')
            if label not in allowed: continue
            output.append({'label':label,'model':name,'model_version':model_status[name]['sha256'],'confidence':round(float(box.conf[0]),3),'box':[round(float(v),1) for v in box.xyxy[0].tolist()]})
    if kind=='cabin' and 'phone' in models:
        h,w=image.shape[:2]
        people=[b for b in output if b['label']=='person' and (b['box'][2]-b['box'][0])*(b['box'][3]-b['box'][1])<w*h*.55]
        model=models['phone']
        phone_ids=[i for i,label in model.names.items() if str(label).lower().replace('_',' ') in ('cell phone','mobile phone')]
        regions=[]
        for hand in hands or []:
            points=np.array(hand);center=points.mean(axis=0);span=max(30,float(np.ptp(points,axis=0).max()))
            regions.append([center[0]-span*1.4,center[1]-span*1.4,center[0]+span*1.4,center[1]+span*1.4])
        if not regions:regions=[person['box'] for person in people[:2]]
        if any(b['label']=='cell phone' and b['confidence']>=.5 for b in output):regions=[]
        for b in regions[:2]:
            pad=max(10,int((b[2]-b[0])*.15));x0=max(0,int(b[0])-pad);x1=min(w,int(b[2])+pad);y0=max(0,int(b[1])-10);y1=min(h,int(b[3])+10)
            crop=image[y0:y1,x0:x1]
            if not crop.size:continue
            result=model.predict(crop,imgsz=640,conf=.25,classes=phone_ids,verbose=False,device='cpu',max_det=5)[0]
            for candidate in result.boxes:
                xy=[float(v) for v in candidate.xyxy[0].tolist()];xy=[xy[0]+x0,xy[1]+y0,xy[2]+x0,xy[3]+y0]
                center=((xy[0]+xy[2])/2,(xy[1]+xy[3])/2)
                if any(existing['label']=='cell phone' and existing['box'][0]<=center[0]<=existing['box'][2] and existing['box'][1]<=center[1]<=existing['box'][3] for existing in output):continue
                output.append({'label':'cell phone','model':'phone','model_version':model_status['phone']['sha256'],'confidence':round(float(candidate.conf[0]),3),'box':xy,'region_refinement':True})
    return output

def analyze(image,kind,t):
    start=time.perf_counter()
    hands=[]
    if kind=='cabin' and hand_marker:
        result=hand_marker.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(image,cv2.COLOR_BGR2RGB)))
        h,w=image.shape[:2]
        hands=[[[float(p.x*w),float(p.y*h)] for p in hand] for hand in result.hand_landmarks]
    boxes=detected(image,kind,hands)
    return {'boxes':boxes,'hands':hands,'timestamp':t,'object_inference_ms':round((time.perf_counter()-start)*1000,1)}

torch.set_num_threads(max(1,min(4,int(os.getenv('INFERENCE_THREADS','2')))))

class ObjectWorker:
    def __init__(self):
        self.executor=ThreadPoolExecutor(max_workers=1,thread_name_prefix='guardian-objects',initializer=lambda:torch.set_num_threads(max(1,min(4,int(os.getenv('INFERENCE_THREADS','2'))))))
        self.future=None
        self.owner=None
        self.last={}
        self.latest={}

    def poll(self):
        if self.future is not None and self.future.done():
            try: self.latest.setdefault(self.owner[0],{})[self.owner[1]]=self.future.result()
            except Exception as exc: self.latest.setdefault(self.owner[0],{})[self.owner[1]]={'boxes':[],'hands':[],'timestamp':0,'error':str(exc)}
            self.future=None
        return self.latest

    def submit(self,key,image,kind,t):
        self.poll()
        if self.future is not None:return
        role=kind
        if kind=='cabin' and 'smoking' in models and (key,'cabin') in self.last:
            # Interleave the heavier cigarette model rather than delaying every phone job.
            if t-self.last.get((key,'smoking'),-1e9)>=1.5 and t-self.last.get((key,'cabin'),-1e9)<1.0:role='smoking'
        interval=1.5 if role=='smoking' else .4 if role=='cabin' else .3
        if t-self.last.get((key,role),-1e9)<interval:return
        self.owner=(key,role)
        self.last[self.owner]=t
        self.future=self.executor.submit(analyze,image.copy(),role,t)

    def forget(self,key):
        self.latest.pop(key,None)
        for entry in list(self.last):
            if entry[0]==key:self.last.pop(entry,None)

    def close(self): self.executor.shutdown(wait=False,cancel_futures=True)
