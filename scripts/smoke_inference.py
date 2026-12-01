"""Explicit local evaluation fixture; no human/camera input, no accuracy claims."""
import argparse,base64,json,time,urllib.request,urllib.error,http.cookiejar,uuid
from datetime import datetime,timezone
import cv2,numpy as np
p=argparse.ArgumentParser();p.add_argument('--api',default='http://127.0.0.1:4000');args=p.parse_args()
jar=http.cookiejar.CookieJar();opener=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
def call(path,body=None,method=None):
 data=None if body is None else json.dumps(body).encode()
 req=urllib.request.Request(args.api+'/api'+path,data=data,method=method or ('GET' if data is None else 'POST'),headers={'Content-Type':'application/json'})
 with opener.open(req,timeout=15) as r:return json.load(r)
def now():return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
user='fixture-'+uuid.uuid4().hex[:10]+'@example.test'
call('/auth/register',{'email':user,'name':'Synthetic evaluation fixture','password':uuid.uuid4().hex})
vehicle=call('/vehicles')[0]['id']
session=call('/vehicles/'+vehicle+'/sessions',{'kind':'cabin','source':'EVALUATION: synthetic black frames (not live camera)','consent':True,'config':{'seat':[0,0,1,1]}})['id']
image=np.zeros((360,640,3),np.uint8)
_,jpg=cv2.imencode('.jpg',image)
encoded='data:image/jpeg;base64,'+base64.b64encode(jpg).decode()
started=time.perf_counter()
for i in range(30):
 last_sent=now()
 call('/sessions/'+session+'/frames',{'image':encoded,'observed_at':last_sent})
 time.sleep(.075)
for attempt in range(60):
 readings=call('/sessions/'+session+'/readings')
 snapshot=call('/vehicles/'+vehicle+'/snapshot')
 current=next(s for s in snapshot['sessions'] if s['id']==session)
 if current.get('latest',{}).get('observed_at')==last_sent:break
 time.sleep(.1)
assert readings,'No processed frames persisted'
latest=current['latest']
assert latest['ear'] is None and latest['pulse']['bpm'] is None
assert latest['assessment']=='cannot assess'
events=call('/vehicles/'+vehicle+'/events')
assert all(e['type']=='driver_face_unavailable' for e in events),'Unexpected fabricated event'
latencies=[r['result']['latency_ms'] for r in readings]
print(json.dumps({'fixture':'synthetic black frame; not accuracy evaluation','sent':30,'historical_samples':len(readings),'history_sampling_hz':2,'elapsed_seconds':round(time.perf_counter()-started,3),'mean_latency_ms':round(sum(latencies)/len(latencies),1),'max_latency_ms':max(latencies),'assessment':latest['assessment'],'pulse':latest['pulse']['state'],'events':[e['type'] for e in events]},indent=2))
call('/sessions/'+session+'/stop',{})
call('/sessions/'+session,method='DELETE')
call('/auth/logout',{})
