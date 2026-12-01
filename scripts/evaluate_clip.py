"""Offline recorded evaluation. Never submits clips into live monitoring or sends video externally."""
import argparse,json,sys,time,os
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('clip');p.add_argument('--kind',choices=['cabin','road'],required=True);p.add_argument('--output',required=True);p.add_argument('--max-frames',type=int,default=900);args=p.parse_args()
root=Path(__file__).resolve().parents[1]
os.environ.setdefault('YOLO_CONFIG_DIR',str(root/'.runtime'/'ultralytics'))
sys.path.insert(0,str(root/'ai-services'/'guardian'))
import cv2,main,numpy as np
cap=cv2.VideoCapture(args.clip)
if not cap.isOpened():raise SystemExit('Could not open recorded evaluation clip')
fps=cap.get(cv2.CAP_PROP_FPS)
if not fps or fps<1:raise SystemExit('Clip must supply a valid frame rate')
records=[];cost=[];index=0;session='offline-evaluation-'+str(time.time_ns())
try:
 while index<args.max_frames:
  ok,image=cap.read()
  if not ok:break
  t=index/fps
  image=cv2.resize(image,(640,round(image.shape[0]*640/image.shape[1])))
  payload=main.Frame(session_id=session,kind=args.kind,image='offline',observed_at='offline',config={'seat':[0,0,1,1],'calibration_mode':'auto','eyes_obscured':False})
  start=time.perf_counter();result=main.process_image(payload,image,t);cost.append((time.perf_counter()-start)*1000)
  # Offline evaluation waits for bounded model work so a fast decoder cannot outrun all object predictions.
  if main.objects.future is not None:main.objects.future.result(timeout=30)
  records.append({'clip_seconds':t,'result':result});index+=1
finally:cap.release()
report={'source':'EXPLICIT RECORDED EVALUATION; not live monitoring','clip':Path(args.clip).name,'frames':len(records),'clip_fps':fps,'processing_ms':{'mean':float(np.mean(cost)) if cost else None,'p95':float(np.percentile(cost,95)) if cost else None},'models':main.model_status,'landmarks':main.landmark_status,'accuracy':'not measured: requires independent labelled ground truth and reference physiology','eye_metrics':'guided calibration from open-eye clip segment; validate the reference pose/eyes independently','records':records}
Path(args.output).parent.mkdir(parents=True,exist_ok=True)
Path(args.output).write_text(json.dumps(report,indent=2),encoding='utf-8')
print(json.dumps({k:v for k,v in report.items() if k not in ('records','models')},indent=2))
