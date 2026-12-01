"""Driver-region measurements, guided calibration and explainable activity association."""
from collections import deque
import math
import numpy as np

RIGHT_EYE = [33, 160, 158, 133, 153, 144]
LEFT_EYE = [362, 385, 387, 263, 373, 380]

def aspect(points, ids):
    a, b, c, d, e, f = points[ids, :2]
    return float((np.linalg.norm(b-f)+np.linalg.norm(c-e))/(2*np.linalg.norm(a-d)+1e-9))

def face_measurements(points, image):
    h, w = image.shape[:2]
    eyes = [points[ids, :2] for ids in (RIGHT_EYE, LEFT_EYE)]
    usable = True
    for eye in eyes:
        lo = np.floor(eye.min(axis=0)-4).astype(int)
        hi = np.ceil(eye.max(axis=0)+4).astype(int)
        if lo[0] < 0 or lo[1] < 0 or hi[0] >= w or hi[1] >= h or hi[0]-lo[0] < 12:
            usable = False
            continue
        region = image[lo[1]:hi[1], lo[0]:hi[0]]
        if region.mean() < 22 or region.std() < 1:
            usable = False
    ear = (aspect(points, RIGHT_EYE)+aspect(points, LEFT_EYE))/2
    if not math.isfinite(ear) or not .015 < ear < .65:
        usable = False
    vertical = points[10]-points[152]
    pitch = math.degrees(math.atan2(-float(vertical[2]), -float(vertical[1])))
    # A geometric estimate calibrated against this driver's neutral pose.
    left, right = points[234], points[454]
    ratio = (points[1, 0]-left[0])/(right[0]-left[0]+1e-9)
    yaw = float(np.degrees(np.arctan((ratio-.5)*2)))
    mar = float(np.linalg.norm(points[13, :2]-points[14, :2])/(np.linalg.norm(points[61, :2]-points[291, :2])+1e-9))
    return {'raw_ear': ear, 'eyes_usable': usable, 'pitch': pitch, 'yaw': yaw, 'mar': mar,
            'face_box': [float(points[:, 0].min()), float(points[:, 1].min()), float(points[:, 0].max()), float(points[:, 1].max())],
            'eye_contours': [eye.tolist() for eye in eyes], 'mouth': ((points[13, :2]+points[14, :2])/2).tolist()}

class Calibration:
    def __init__(self):
        self.samples = deque(maxlen=100)
        self.ready = False
        self.threshold = None
        self.pitch = self.yaw = 0
        self.epoch = None

    def update(self, t, measured, config, blink_score=None):
        epoch = config.get('calibration_epoch', 0)
        if epoch != self.epoch:
            self.__init__()
            self.epoch = epoch
        if config.get('calibration_mode') == 'manual' and config.get('eyes_validated'):
            self.ready = True
            self.threshold = config.get('ear_threshold', .21)
            self.pitch = config.get('neutral_pitch', 0)
            self.yaw = config.get('neutral_yaw', 0)
        obscured = config.get('eyes_obscured', False)
        eligible = measured and measured['eyes_usable'] and not obscured
        if not eligible:
            if not self.ready: self.samples.clear()
            return self.status('Eyes obscured/poor visibility' if obscured else 'Keep one unobscured face inside the driver region', suspended=True)
        if not self.ready:
            # Reject closed-eye samples while learning an open-eye baseline.
            opened = measured['raw_ear'] >= (.12 if blink_score is not None else .18) and (blink_score is None or blink_score < .30)
            if not opened:
                return self.status('Look straight with both eyes open for 3 seconds')
            if self.samples and t-self.samples[-1][0] > .75: self.samples.clear()
            self.samples.append((t, measured['raw_ear'], measured['pitch'], measured['yaw']))
            if len(self.samples) >= 12 and t-self.samples[0][0] >= 3:
                values = np.array(self.samples)
                if np.std(values[:, 2]) < 7 and np.std(values[:, 3]) < 7:
                    self.threshold = float(np.clip(np.percentile(values[:, 1], 70)*.72, .07, .30))
                    self.pitch = float(np.median(values[:, 2]))
                    self.yaw = float(np.median(values[:, 3]))
                    self.ready = True
                else:
                    self.samples.popleft()
        return self.status('Calibrated; eye-closure and pose rules active' if self.ready else 'Look straight, keep eyes open and stay still for 3 seconds')

    def status(self, message, suspended=False):
        span = self.samples[-1][0]-self.samples[0][0] if len(self.samples)>1 else 0
        return {'state': 'suspended' if suspended else 'ready' if self.ready else 'calibrating',
                'message': message, 'progress': 1 if self.ready else min(.99, span/3, len(self.samples)/12),
                'samples': len(self.samples), 'ear_threshold': self.threshold,
                'neutral_pitch': self.pitch, 'neutral_yaw': self.yaw}

def inside(box, seat, w, h):
    x, y, width, height = seat
    cx, cy = (box[0]+box[2])/2/w, (box[1]+box[3])/2/h
    return x <= cx <= x+width and y <= cy <= y+height

def near_box(point, box, pad):
    return box[0]-pad <= point[0] <= box[2]+pad and box[1]-pad <= point[1] <= box[3]+pad

def associate_activities(boxes, hands, measured, seat, image_shape, available, fresh=True):
    """No phone alert from a mounted phone, smoking from a gesture alone or alcohol inference."""
    h, w = image_shape[:2]
    people = [b for b in boxes if b['label']=='person' and b.get('stable') and inside(b['box'],seat,w,h)]
    person = people[0]['box'] if len(people)==1 else None
    face = measured.get('face_box') if measured else None
    fw = max(30, face[2]-face[0]) if face else (person[2]-person[0])*.35 if person else 60
    def driver_object(b):
        return inside(b['box'],seat,w,h) and (person is not None or face is not None)
    def held(b):
        return any(near_box(p, b['box'], fw*.18) and (person is None or near_box(p,person,0)) for hand in hands for p in hand)
    def near_head(b):
        if not face: return False
        center = [(b['box'][0]+b['box'][2])/2,(b['box'][1]+b['box'][3])/2]
        return near_box(center,face,fw*.45) and abs(center[0]-(face[0]+face[2])/2)>fw*.3
    def mouth_object(b):
        if not measured: return False
        cx,cy=(b['box'][0]+b['box'][2])/2,(b['box'][1]+b['box'][3])/2
        mouth=measured['mouth']
        return math.hypot(cx-mouth[0],cy-mouth[1]) < fw*.65 or near_box(mouth,b['box'],fw*.15)
    candidates = [b for b in boxes if fresh and b.get('stable') and driver_object(b)]
    definitions = {
        'possible_phone_use': ('Phone interaction', 'phone', [b for b in candidates if b['label'] in ('cell phone','phone use','using phone','mobile phone') and (held(b) or near_head(b) or b['label'] in ('phone use','using phone'))], 'Tracked phone in the configured driver region with hand overlap or side-of-head proximity for 2 seconds'),
        'possible_smoking': ('Possible smoking', 'smoking', [b for b in candidates if b['model']=='smoking' and (b['label'] in ('smoking','smoking action') or mouth_object(b))], 'Tracked cigarette near driver mouth, or trained smoking-action class, for 2 seconds'),
        'possible_drinking_action': ('Possible drinking action', 'containers', [b for b in candidates if b['label'] in ('bottle','cup','wine glass') and mouth_object(b) and held(b)], 'Tracked container held near driver mouth for 2 seconds; object/hand/face heuristic, contents unknown'),
        'possible_sharp_object': ('Possible sharp object', 'sharp', [b for b in candidates if b['label'] in ('knife','scissors','blade','sharp object')], 'Tracked supported sharp-object class in configured driver region for 2 seconds; intent unknown'),
    }
    signals, evidence, states = {}, {}, {}
    feature_fresh=lambda feature: fresh.get(feature,False) if isinstance(fresh,dict) else fresh
    for event,(title,feature,matched,rule) in definitions.items():
        supported = available.get(feature,False)
        signals[event] = bool(matched) and supported and feature_fresh(feature)
        evidence[event] = {'rule':rule,'track_ids':[b['track_id'] for b in matched], 'confidence':max((b['confidence'] for b in matched),default=None), 'hand_landmarks':bool(hands), 'association': 'configured driver seat', 'model_versions':sorted({b['model_version'] for b in matched}), 'detection_frame_timestamps':sorted({b['observed_at'] for b in matched if 'observed_at' in b})}
        visible = any(b['label']=='cell phone' for b in boxes) if feature=='phone' else False
        states[event] = {'title':title, 'state': 'model unavailable' if not supported else 'cannot assess: objects delayed' if not feature_fresh(feature) else 'evidence present; validating duration' if matched else 'phone visible; driver interaction unconfirmed' if visible else 'no supporting observation', 'active':bool(matched) and supported and feature_fresh(feature), 'rule':rule}
    return signals,evidence,states
