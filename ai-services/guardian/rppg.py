"""Timestamp-aware POS rPPG. Research estimate; quality heuristics need device validation."""
from collections import deque
import numpy as np
import cv2

class Pulse:
    def __init__(self):
        self.samples = deque(maxlen=1200)
        self.previous = None
        self.last_estimate = -1e9
        self.cached = None

    def reset(self):
        self.samples.clear()
        self.previous = None
        self.last_estimate = -1e9
        self.cached = None

    def add(self, image, points, t):
        if points is None:
            self.reset()
            return {'state': 'face unavailable', 'bpm': None, 'quality': None, 'waveform': []}
        # Forehead and both cheeks: avoid eyes, mouth, facial silhouette.
        mask = np.zeros(image.shape[:2], np.uint8)
        for ids in ([109, 10, 338, 337, 151, 108], [50, 101, 205, 187, 123], [280, 330, 425, 411, 352]):
            cv2.fillConvexPoly(mask, np.array([points[i][:2] for i in ids], np.int32), 255)
        # Broad chrominance + brightness mask; skin coverage bias must be evaluated.
        ycc = cv2.cvtColor(image, cv2.COLOR_BGR2YCrCb)
        skin = cv2.inRange(ycc, np.array([35, 125, 70], np.uint8), np.array([235, 185, 140], np.uint8))
        valid = (mask > 0) & (skin > 0)
        coverage = float(valid.sum()) / max(1, int((mask > 0).sum()))
        center = np.mean(points[[1, 50, 280], :2], axis=0)
        motion = 0 if self.previous is None else float(np.linalg.norm(center-self.previous)) / image.shape[1]
        self.previous = center
        if coverage < .45 or valid.sum() < 100 or motion > .018:
            self.samples.clear()
            return {'state': 'poor signal', 'reason': 'Motion, illumination or insufficient skin coverage', 'bpm': None, 'quality': None, 'waveform': []}
        rgb = image[valid][:, ::-1].mean(axis=0)
        if self.samples and (t <= self.samples[-1][0] or t-self.samples[-1][0] > .5):
            self.samples.clear()
        self.samples.append((t, rgb))
        while self.samples and t-self.samples[0][0] > 25:
            self.samples.popleft()
        values=list(self.samples)
        duration=t-values[0][0] if values else 0
        if len(values)>=20 and duration>0 and (len(values)-1)/duration<9.5:
            return {'state':'poor signal','reason':f'Only {(len(values)-1)/duration:.1f} valid frames/s; camera rPPG needs at least 10', 'bpm':None,'quality':None,'waveform':[],'samples':len(values),'window_seconds':round(duration,1)}
        if len(values)<180 or duration<18: self.cached=None
        if self.cached is None or t-self.last_estimate>=1:
            self.cached=estimate(values)
            self.last_estimate=t
        return {**self.cached,'samples':len(values),'window_seconds':round(duration,1)}

def estimate(samples):
    empty = {'state':'acquiring signal', 'bpm':None, 'quality':None, 'waveform':[], 'samples':len(samples)}
    if len(samples)<180: return empty
    times = np.array([s[0] for s in samples])
    duration = times[-1]-times[0]
    if duration<18: return empty
    intervals = np.diff(times)
    rate = 1/np.median(intervals)
    if rate<10 or intervals.max()>.5: return {**empty, 'state':'poor signal', 'reason':'Requires at least 10 valid frames/s without gaps'}
    colors = np.array([s[1] for s in samples])
    grid = np.arange(times[0],times[-1],1/rate)
    colors = np.column_stack([np.interp(grid,times,colors[:,c]) for c in range(3)])
    # POS sliding 1.6 second projection + overlap-add, Wang et al. 2017.
    signal = np.zeros(len(grid))
    size = max(16,int(rate*1.6))
    for end in range(size,len(grid)+1):
        norm = colors[end-size:end]/(colors[end-size:end].mean(axis=0)+1e-9)-1
        s1=norm[:,1]-norm[:,2]; s2=norm[:,1]+norm[:,2]-2*norm[:,0]
        h=s1+(s1.std()/(s2.std()+1e-9))*s2
        signal[end-size:end] += h-h.mean()
    signal -= np.polyval(np.polyfit(np.arange(len(signal)),signal,1),np.arange(len(signal)))
    freq=np.fft.rfftfreq(len(signal),1/rate)
    spectrum=np.fft.rfft(signal*np.hanning(len(signal)))
    band=(freq>=.7)&(freq<=3.0)
    power=abs(spectrum)**2
    if not band.any() or power[band].sum()<1e-12: return {**empty,'state':'poor signal','reason':'No pulsatile signal'}
    peak=np.where(band)[0][np.argmax(power[band])]
    quality=float(power[band & (abs(freq-freq[peak])<.15)].sum()/power[band].sum())
    filtered=np.fft.irfft(np.fft.rfft(signal)*band,n=len(signal))
    waveform=[{'t':float(grid[i]),'value':round(float(filtered[i]/(filtered.std()+1e-9)),4)} for i in np.linspace(max(0,len(grid)-int(rate*8)),len(grid)-1,min(160,len(grid))).astype(int)]
    if quality<.55: return {**empty,'state':'poor signal','quality':round(quality,3),'reason':'Low spectral concentration','waveform':waveform}
    return {'state':'estimate available','bpm':round(float(freq[peak]*60),1),'quality':round(quality,3),'waveform':waveform,'window_seconds':round(duration,1),'samples':len(samples),'source':'camera rPPG (POS research implementation)'}
