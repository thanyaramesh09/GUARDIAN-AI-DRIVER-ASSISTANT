import json,time,sys,os
from pathlib import Path
import cv2,numpy as np
root=Path.cwd();os.environ['YOLO_CONFIG_DIR']=str(root/'.runtime/ultralytics');sys.path.insert(0,str(root/'ai-services/guardian'))
import main
from object_worker import analyze
portrait=cv2.imread('.runtime/evaluation/portrait.jpg');scale=min(640/portrait.shape[1],480/portrait.shape[0]);portrait=cv2.resize(portrait,(round(portrait.shape[1]*scale),round(portrait.shape[0]*scale)))
payload=main.Frame(session_id='public-portrait-calibration-smoke',kind='cabin',image='offline',observed_at='offline',config={'seat':[0,0,1,1]})
cost=[];started=time.perf_counter()
for i in range(60):
 begin=time.perf_counter();result=main.process_image(payload,portrait,i/15);cost.append((time.perf_counter()-begin)*1000);time.sleep(max(0,1/15-(time.perf_counter()-begin)))
summary={'source':'Google public portrait test image repeated; calibration/performance smoke, not human-video accuracy','face':main.landmark_status,'hands':main.hand_status,'capabilities':main.capabilities(),'calibration':result['calibration'],'raw_ear':result['raw_ear'],'ear':result['ear'],'actual_fps':round(60/(time.perf_counter()-started),2),'fast_path_ms_mean':round(float(np.mean(cost)),1),'fast_path_ms_p95':round(float(np.percentile(cost,95)),1),'events':[e['type'] for e in result['events']]}
main.objects.executor.shutdown(wait=True)
phones=[]
labels=root/'.runtime/evaluation/coco128/labels/train2017'
for path in labels.glob('*.txt'):
 rows=[line.split() for line in path.read_text().splitlines() if line.strip()]
 if not any(row[0]=='67' for row in rows):continue
 image=cv2.imread(str(root/'.runtime/evaluation/coco128/images/train2017'/f'{path.stem}.jpg'))
 scale=min(640/image.shape[1],640/image.shape[0]);image=cv2.resize(image,(round(image.shape[1]*scale),round(image.shape[0]*scale)))
 packet=analyze(image,'cabin',0)
 found=[b for b in packet['boxes'] if b['label']=='cell phone']
 phones.append({'fixture':path.stem,'labelled_phone_count':sum(r[0]=='67' for r in rows),'detected_phones':len(found),'confidence':[b['confidence'] for b in found],'hands':len(packet['hands']),'processing_ms':packet['object_inference_ms']})
summary['phone_smoke']=phones
Path('.runtime/evaluation/monitoring-smoke.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
print(json.dumps(summary,indent=2))
assert summary['calibration']['state']=='ready',summary
assert summary['ear'] is not None,summary
assert any(row['detected_phones']>0 for row in phones),phones
