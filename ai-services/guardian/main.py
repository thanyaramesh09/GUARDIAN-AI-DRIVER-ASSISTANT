"""GUARDIAN local driver/road inference with guided calibration and bounded object work."""
import base64
import hmac
import io
import os
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
import cv2
import numpy as np
from PIL import Image
from fastapi import FastAPI, Header, HTTPException, Depends
from pydantic import BaseModel, Field
from temporal import Rules, Tracker, angle_difference
from driver_signals import Calibration, face_measurements, associate_activities, inside
from object_worker import ObjectWorker, models, model_status, detected, capabilities, hand_status
from rppg import Pulse

app=FastAPI(title='GUARDIAN local inference')
lock=Lock()
objects=ObjectWorker()
landmarker=None
landmark_status='model unavailable'
try:
    import mediapipe as mp
    from mediapipe.tasks import python
    from mediapipe.tasks.python import vision
    face_path=os.getenv('FACE_LANDMARKER_PATH') or str(Path(__file__).parent/'models/face_landmarker.task')
    if Path(face_path).is_file():
        landmarker=vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
            base_options=python.BaseOptions(model_asset_path=face_path),num_faces=2,
            min_face_detection_confidence=.6,min_face_presence_confidence=.6,
            output_face_blendshapes=True))
        landmark_status='loaded; guided 3-second calibration'
except Exception as exc: landmark_status=f'model unavailable: {exc}'

class Frame(BaseModel):
    session_id:str=Field(min_length=1,max_length=100)
    kind:str
    image:str=Field(max_length=1500000)
    observed_at:str
    config:dict=Field(default_factory=dict)

def authorize(x_service_token:str=Header(default='')):
    secret=os.getenv('INFERENCE_TOKEN','')
    if not secret or not hmac.compare_digest(secret,x_service_token): raise HTTPException(403,'Inference service token missing or invalid')

states={}
def state_for(key,t):
    for old in list(states):
        if t-states[old]['last']>90:
            objects.forget(old)
            del states[old]
    if key not in states:
        if len(states)>=16: raise HTTPException(429,'Too many inference sessions')
        states[key]={'last':None,'rules':Rules(),'tracker':Tracker(),'pulse':Pulse(),'calibration':Calibration(),
                     'counts':deque(maxlen=7),'frame_times':deque(maxlen=60),'anomaly':None,'objects':[], 'object_time':None,'packet_times':{},'trackers':{},'outputs':{}}
    s=states[key]
    if s['last'] is not None and t<=s['last']: raise HTTPException(409,'Frame timestamp out of order')
    s['last']=t
    return s

@app.get('/health',dependencies=[Depends(authorize)])
def health():
    return {'status':'online','models':model_status,'landmarks':landmark_status,'hand_landmarks':hand_status,
            'capabilities':capabilities(),'pipeline_version':'guardian-live-v2','sessions':len(states),'raw_video_retained':False}

@app.on_event('shutdown')
def shutdown():
    objects.close()
    if landmarker: landmarker.close()

@app.post('/process',dependencies=[Depends(authorize)])
def process(payload:Frame):
    if payload.kind not in ('cabin','road'): raise HTTPException(400,'Unknown camera kind')
    try:
        t=datetime.fromisoformat(payload.observed_at.replace('Z','+00:00')).timestamp()
        if abs(time.time()-t)>6: raise ValueError('timestamp')
        raw=base64.b64decode(payload.image.split(',',1)[-1],validate=True)
        if len(raw)>1100000: raise ValueError('size')
        with Image.open(io.BytesIO(raw)) as header:
            if header.format!='JPEG' or header.width>1920 or header.height>1080: raise ValueError('JPEG dimensions')
        image=cv2.imdecode(np.frombuffer(raw,np.uint8),cv2.IMREAD_COLOR)
        if image is None: raise ValueError('decode')
    except Exception as exc: raise HTTPException(400,'Invalid frame or timestamp') from exc
    with lock: return process_image(payload,image,t)

def driver_face(image,seat):
    if landmarker is None: return None,None,False
    h,w=image.shape[:2]
    x,y,sw,sh=seat
    x0,y0=max(0,int(x*w)),max(0,int(y*h))
    x1,y1=min(w,int((x+sw)*w)),min(h,int((y+sh)*h))
    crop=image[y0:y1,x0:x1]
    if crop.size==0: return None,None,False
    rgb=np.ascontiguousarray(cv2.cvtColor(crop,cv2.COLOR_BGR2RGB))
    faces=landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=rgb))
    candidates=[]
    for i,face in enumerate(faces.face_landmarks):
        points=np.array([[x0+p.x*(x1-x0),y0+p.y*(y1-y0),p.z*(x1-x0)] for p in face])
        if inside([points[:,0].min(),points[:,1].min(),points[:,0].max(),points[:,1].max()],seat,w,h):
            blink=None
            if faces.face_blendshapes and len(faces.face_blendshapes)>i:
                scores={c.category_name:c.score for c in faces.face_blendshapes[i]}
                blink=max(scores.get('eyeBlinkLeft',0),scores.get('eyeBlinkRight',0))
            candidates.append((points,blink))
    if len(candidates)==1: return candidates[0][0],candidates[0][1],False
    return None,None,len(candidates)>1

def process_image(payload,image,t):
    started=time.perf_counter()
    s=state_for(payload.session_id,t)
    h,w=image.shape[:2]
    s['frame_times'].append(t)
    span=s['frame_times'][-1]-s['frame_times'][0]
    fps=(len(s['frame_times'])-1)/span if span>0 else None
    gray=cv2.cvtColor(image,cv2.COLOR_BGR2GRAY)
    light=float(gray.mean())
    blur=float(cv2.Laplacian(gray,cv2.CV_64F).var())
    usable=30<light<230 and blur>12
    visibility='usable' if usable else 'poor lighting or blur'
    packets=objects.poll().get(payload.session_id,{})
    primary='road' if payload.kind=='road' else 'cabin'
    packet=packets.get(primary)
    for role,completed in packets.items():
        if completed.get('timestamp')!=s['packet_times'].get(role):
            s['packet_times'][role]=completed['timestamp']
            tracker=s['trackers'].setdefault(role,Tracker(max_age=3))
            tracked=tracker.update(completed.get('boxes',[]),completed['timestamp'])
            for b in tracked:b['observed_at']=completed['timestamp']
            s['outputs'][role]=tracked
            if role==primary and usable:s['counts'].append(sum(b['label']=='person' and b.get('stable') for b in tracked))
    if usable:objects.submit(payload.session_id,image,payload.kind,t)
    s['object_time']=packet['timestamp'] if packet else None
    age=t-s['object_time'] if s['object_time'] is not None else None
    fresh=usable and age is not None and 0<=age<2.0 and not packet.get('error')
    boxes=[b for group in s['outputs'].values() for b in group if usable and 0<=t-b['observed_at']<(2.5 if b['model']=='smoking' else 2.0)]
    result={'model_version':'guardian-live-v2','throughput_fps':round(fps,2) if fps else None,
            'events':[],'detections':boxes,'detection_timestamp':s['object_time'],
            'object_age_seconds':round(age,2) if age is not None else None,
            'smoking_detection_timestamp':packets.get('smoking',{}).get('timestamp'),
            'object_inference_ms':packet.get('object_inference_ms') if packet else None,
            'object_error':packet.get('error') if packet else None,
            'image_width':w,'image_height':h,'visibility':visibility,'models':model_status,
            'capabilities':capabilities(),'landmarks':landmark_status,'hand_landmarks':hand_status,
            'assessment':'cannot assess'}
    if payload.kind=='road':
        result['assessment']='object detector acquiring' if usable and not fresh else 'road objects observed; path relevance and distance unknown' if fresh else 'cannot assess'
        for b in boxes:
            if b.get('stable') and b['duration_seconds']>=1:
                result['events'].append({'type':'road_'+b['label'].replace(' ','_'),'observed_at':datetime.fromtimestamp(b['observed_at'],timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z'),'severity':'MEDIUM','confidence':b['confidence'],
                    'rule':'Same-class track over >=1 second; path relevance and distance unknown',
                    'measurements':{'track_id':b['track_id'],'duration_seconds':b['duration_seconds'],'distance_m':None,'time_to_collision':None,'path_relevance':'unknown','model':b['model_version'],'detection_timestamp':s['object_time']}})
        result['fast_path_ms']=round((time.perf_counter()-started)*1000,1)
        return result
    seat=payload.config.get('seat',[0,0,1,1])
    points,blink,ambiguous=driver_face(image,seat) if usable else (None,None,False)
    measured=face_measurements(points,image) if points is not None else None
    calibration=s['calibration'].update(t,measured,payload.config,blink)
    result['calibration']=calibration
    eye_valid=measured is not None and measured['eyes_usable'] and not payload.config.get('eyes_obscured',False)
    if measured and s['calibration'].ready and abs(angle_difference(measured['yaw'],s['calibration'].yaw))>30:
        eye_valid=False
        calibration.update(state='suspended',message='Head turned too far for reliable eye metrics; sustained head-turn rule remains active')
    raw_ear=measured['raw_ear'] if eye_valid else None
    ear=raw_ear if calibration['state']=='ready' and eye_valid else None
    rule_config={**payload.config,'ear_threshold':s['calibration'].threshold or .21,
                 'neutral_pitch':s['calibration'].pitch,'neutral_yaw':s['calibration'].yaw}
    signals,evidence,activity=associate_activities(boxes,packet.get('hands',[]) if packet else [],measured,seat,image.shape,capabilities(),{'phone':fresh,'containers':fresh,'sharp':fresh,'smoking':usable and packets.get('smoking',{}).get('timestamp') is not None and 0<=t-packets['smoking']['timestamp']<2.5})
    if 'drinking' in models and fresh and measured:
        action=[b for b in boxes if b['model']=='drinking' and b.get('stable') and inside(b['box'],seat,w,h)]
        if action:
            signals['drinking_action_detected']=True
            evidence['drinking_action_detected']={'rule':'Trained drinking-action class tracked in driver seat for 2 seconds','track_ids':[b['track_id'] for b in action],'confidence':max(b['confidence'] for b in action)}
    timed_signals={name:{'active':active,'observed_at':max(evidence.get(name,{}).get('detection_frame_timestamps',[]),default=s['object_time'] or t)} for name,active in signals.items()}
    temporal=s['rules'].update(t,ear,measured['yaw'] if measured and s['calibration'].ready else None,
        measured['pitch'] if measured and s['calibration'].ready else None,measured['mar'] if measured else None,timed_signals,rule_config)
    for event in temporal['events']:
        if event['type'] in evidence:
            item=evidence[event['type']]
            event['rule']=item['rule']
            event['confidence']=item['confidence']
            event['measurements'].update({**item,'detection_timestamp':max(item.get('detection_frame_timestamps',[]),default=s['object_time'])})
            source_time=event['measurements']['detection_timestamp']
            if source_time is not None:event['observed_at']=datetime.fromtimestamp(source_time,timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        if event['type'] in activity: activity[event['type']]['state']='sustained observation — backend alert rule met'
    for name,item in activity.items():
        item['duration_seconds']=temporal.get('signal_durations',{}).get(name,0) if item['active'] else 0
        item['confidence']=evidence[name].get('confidence')
    result.update(temporal)
    # At low sampling rates a blink can fall entirely between frames. Keep EAR/long
    # closure available, but suspend precise blink duration/count rather than inventing them.
    blink_valid=fps is not None and fps>=10 and ear is not None
    if not blink_valid:
        result['blink_count_60s']=None
        result['last_blink_duration']=None
    result['blink_assessment']='available after valid observation coverage' if blink_valid else 'Cannot measure brief blinks reliably below 10 fps or while eyes are unavailable'
    result.update({'raw_ear':raw_ear,'ear':ear,'ear_threshold':s['calibration'].threshold,
        'pitch':measured['pitch'] if measured else None,'yaw':measured['yaw'] if measured else None,
        'relative_pitch':angle_difference(measured['pitch'],s['calibration'].pitch) if measured and s['calibration'].ready else None,
        'relative_yaw':angle_difference(measured['yaw'],s['calibration'].yaw) if measured and s['calibration'].ready else None,
        'mar':measured['mar'] if measured else None,'activity':activity,
        'driver_face_box':measured['face_box'] if measured else None,'eye_contours':measured['eye_contours'] if measured else [],
        'face_state':'ambiguous driver region: narrow the seat region' if ambiguous else 'face available' if measured else 'face unavailable',
        'eye_state':'calibrated estimate' if ear is not None else calibration['message']})
    result['assessment']='driver measurements available' if measured else 'cannot assess'
    result['visible_occupants']=int(np.median(s['counts'])) if fresh and len(s['counts'])>=3 else None
    result['occupancy_limit']='Visible occupants only; occlusion can undercount'
    occupied=measured is not None and any(b['label']=='person' and b.get('stable') and inside(b['box'],seat,w,h) for b in boxes)
    delta=t-s.get('occupancy_last',t)
    if occupied and s.get('was_occupied') and 0<delta<=.5:
        s['occupied_seconds']=s.get('occupied_seconds',0)+delta
        s['continuous_occupancy_seconds']=s.get('continuous_occupancy_seconds',0)+delta
    else: s['continuous_occupancy_seconds']=0
    s['was_occupied']=occupied
    s['occupancy_last']=t
    result['observed_driver_seat_occupancy_seconds']=round(s.get('occupied_seconds',0),1)
    result['continuous_driver_seat_occupancy_seconds']=round(s.get('continuous_occupancy_seconds',0),1)
    if s.get('continuous_occupancy_seconds',0)>=2700:
        result['events'].append({'type':'prolonged_seat_occupancy','severity':'LOW','rule':'Face and driver-seat person observed continuously for >=45 minutes','measurements':{'observed_seconds':s['continuous_occupancy_seconds']}})
    if points is None and landmarker:
        if s.get('missing_since') is None: s['missing_since']=t
        elif t-s['missing_since']>=3:
            result['events'].append({'type':'driver_face_unavailable','severity':'MEDIUM','rule':'No unambiguous driver-region face for 3 seconds','measurements':{'duration_seconds':t-s['missing_since']}})
    else: s['missing_since']=None
    result['pulse']=s['pulse'].add(image,points,t) if usable else {'state':'poor signal','reason':'Poor lighting/blur','bpm':None,'waveform':[]}
    if not usable: s['pulse'].reset()
    pulse=result['pulse']
    if pulse['state']=='estimate available' and (pulse['bpm']<payload.config.get('pulse_low',45) or pulse['bpm']>payload.config.get('pulse_high',140)):
        if s['anomaly'] is None: s['anomaly']=t
        persistence=payload.config.get('pulse_anomaly_seconds',15)
        if t-s['anomaly']>=persistence:
            result['events'].append({'type':'possible_physiological_anomaly','severity':'HIGH','rule':f'Quality-accepted camera pulse outside configured limits for {persistence}s; not a diagnosis','measurements':{'bpm':pulse['bpm'],'quality':pulse['quality'],'source':'camera rPPG','duration_seconds':t-s['anomaly']}})
    else: s['anomaly']=None
    result['fast_path_ms']=round((time.perf_counter()-started)*1000,1)
    return result
