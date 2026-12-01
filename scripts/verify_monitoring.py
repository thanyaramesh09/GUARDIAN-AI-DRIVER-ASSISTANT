"""Actual API/worker calibration smoke with an explicitly labelled still-image evaluation source."""
import argparse,base64,http.cookiejar,json,time,urllib.request,uuid
from datetime import datetime,timezone
from pathlib import Path
import cv2
p=argparse.ArgumentParser();p.add_argument('--api',default='http://127.0.0.1:4000');p.add_argument('--image',required=True);args=p.parse_args()
image=cv2.imread(args.image)
if image is None:raise SystemExit('Evaluation image unavailable')
scale=min(640/image.shape[1],480/image.shape[0]);image=cv2.resize(image,(round(image.shape[1]*scale),round(image.shape[0]*scale)))
_,encoded=cv2.imencode('.jpg',image);jpeg='data:image/jpeg;base64,'+base64.b64encode(encoded).decode()
opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def call(path,body=None,method=None):
 req=urllib.request.Request(args.api+'/api'+path,data=None if body is None else json.dumps(body).encode(),method=method or ('GET' if body is None else 'POST'),headers={'Content-Type':'application/json'})
 with opener.open(req,timeout=15) as response:return json.load(response)
def now():return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
call('/auth/register',{'email':f'calibration-fixture-{uuid.uuid4().hex[:8]}@example.test','password':uuid.uuid4().hex,'name':'Recorded evaluation fixture'})
vehicle=call('/vehicles')[0]['id'];session=call(f'/vehicles/{vehicle}/sessions',{'kind':'cabin','source':'EVALUATION: public still image, not live driving','consent':True,'config':{'seat':[0,0,1,1]}})['id']
def send(seconds):
 end=time.perf_counter()+seconds
 while time.perf_counter()<end:
  start=time.perf_counter();call(f'/sessions/{session}/frames',{'image':jpeg,'observed_at':now()});time.sleep(max(.001,.06-(time.perf_counter()-start)))
def latest():
 snapshot=call(f'/vehicles/{vehicle}/snapshot');return next(s for s in snapshot['sessions'] if s['id']==session)['latest']
try:
 send(6);time.sleep(.3);sample=latest()
 assert sample and sample['calibration']['state']=='ready',sample
 assert sample['ear'] is not None,sample
 report={'source':'explicit public still-image evaluation; not a human accuracy study','pipeline':sample['model_version'],'calibration':sample['calibration'],'ear':sample['ear'],'processed_fps':sample['throughput_fps'],'fast_path_ms':sample['fast_path_ms'],'latency_ms':sample['latency_ms'],'model_capabilities':sample['capabilities'],'pulse':sample['pulse']['state'],'false_alert_types':[e['type'] for e in call(f'/vehicles/{vehicle}/events')]}
 call(f'/sessions/{session}/config',{'eyes_obscured':True},'PATCH');send(.5);time.sleep(.3);blocked=latest();assert blocked['ear'] is None and blocked['calibration']['state']=='suspended',blocked
 report['sunglasses_control_verified']=True
 call(f'/sessions/{session}/config',{'eyes_obscured':False,'recalibrate':True},'PATCH');send(.5);time.sleep(.3);reset=latest();assert reset['calibration']['state']=='calibrating',reset
 report['live_recalibration_verified']=True
 print(json.dumps(report,indent=2))
finally:
 call(f'/sessions/{session}/stop',{});call(f'/sessions/{session}',method='DELETE');call('/auth/logout',{})
