"""Session scoped temporal rules. Gaps invalidate continuity, never imply a safe result."""
from collections import deque

def angle_difference(value, neutral):
    return (value-neutral+180)%360-180

class Rules:
    def __init__(self):
        self.last=None; self.since={}; self.eyes=deque(); self.blinks=deque(); self.closed=None; self.eye_closed_state=False
    def update(self,t,ear=None,yaw=None,pitch=None,mar=None,signals=None,config=None):
        config=config or {}; events=[]
        if self.last is not None and (t<=self.last or t-self.last>.5):
            self.since.clear(); self.closed=None; self.eyes.clear(); self.eye_closed_state=False
        dt=0 if self.last is None else max(0,min(.5,t-self.last)); self.last=t
        closed=ear is not None and ear<config.get('ear_threshold',.21)*(1.08 if self.eye_closed_state else 1)
        self.eye_closed_state=closed
        if ear is not None:
            self.eyes.append((t,dt,closed))
            if closed and self.closed is None: self.closed=t
            if not closed and self.closed is not None:
                duration=t-self.closed
                if .06<=duration<=.6: self.blinks.append((t,duration))
                self.closed=None
        else: self.closed=None
        while self.eyes and t-self.eyes[0][0]>60: self.eyes.popleft()
        while self.blinks and t-self.blinks[0][0]>60: self.blinks.popleft()
        valid=sum(v[1] for v in self.eyes); closed_time=sum(v[1] for v in self.eyes if v[2])
        perclos=closed_time/valid if valid>=30 else None
        conditions={
          'possible_drowsiness':(closed,config.get('eye_closed_seconds',2),'EAR below calibrated threshold continuously'),
          'sustained_head_turn':(yaw is not None and abs(angle_difference(yaw,config.get('neutral_yaw',0)))>30,3,'Head yaw exceeds calibrated neutral by 30 degrees for 3 seconds'),
          'sustained_head_down':(pitch is not None and angle_difference(pitch,config.get('neutral_pitch',0))>20,3,'Head pitch exceeds calibrated neutral by 20 degrees for 3 seconds'),
          'yawning':(mar is not None and mar>.65,2,'Mouth opening ratio above 0.65 for 2 seconds; supporting fatigue signal'),
        }
        signal_times={}
        for name,value in (signals or {}).items():
            active=value.get('active',False) if isinstance(value,dict) else value
            signal_times[name]=min(t,value.get('observed_at',t)) if isinstance(value,dict) else t
            conditions[name]=(active,2,'Tracked detection with driver-region evidence for 2 seconds')
        signal_durations={} 
        for previous in list(self.since):
            if previous not in conditions: self.since.pop(previous,None)
        for name,(active,seconds,rule) in conditions.items():
            if active:
                sample_time=signal_times.get(name,t)
                if name not in self.since: self.since[name]=sample_time
                duration=max(0,sample_time-self.since[name])
                if name in signal_times:signal_durations[name]=round(duration,2)
                if duration>=seconds: events.append({'type':name,'severity':'HIGH' if name=='possible_drowsiness' else 'MEDIUM','rule':rule,'measurements':{'duration_seconds':round(duration,2),'ear':ear,'yaw':yaw,'pitch':pitch,'mar':mar}})
            else: self.since.pop(name,None)
        return {'events':events,'signal_durations':signal_durations,'perclos':perclos if ear is not None else None,'perclos_window_seconds':60,'valid_eye_seconds':round(valid,2),'blink_count_60s':len(self.blinks) if ear is not None and valid>=30 else None,'last_blink_duration':self.blinks[-1][1] if ear is not None and self.blinks else None,'closure_seconds':0 if self.closed is None else t-self.closed}

class Tracker:
    def __init__(self,max_age=1): self.tracks={}; self.next=1; self.max_age=max_age
    def update(self,detections,t):
        self.tracks={k:v for k,v in self.tracks.items() if t-v['last']<self.max_age}
        used=set()
        for d in detections:
            best=None; score=.2
            for key,track in self.tracks.items():
                if key in used or track['label']!=d['label']: continue
                a=track['box']; b=d['box']; inter=max(0,min(a[2],b[2])-max(a[0],b[0]))*max(0,min(a[3],b[3])-max(a[1],b[1]))
                iou=inter/max(1,(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-inter)
                if iou>score: best=key; score=iou
            if best is None: best=self.next; self.next+=1; self.tracks[best]={'first':t,'hits':0}
            track=self.tracks[best]; track.update(d); track['last']=t; track['hits']+=1; used.add(best)
            d['track_id']=best; d['duration_seconds']=t-track['first']; d['stable']=track['hits']>=3
        return detections
