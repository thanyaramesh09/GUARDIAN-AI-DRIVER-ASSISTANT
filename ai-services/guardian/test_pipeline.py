import unittest
import math
import numpy as np
from temporal import Rules,Tracker
from rppg import estimate
class TemporalTests(unittest.TestCase):
 def test_normal_blinks_not_alerted(self):
  rules=Rules();events=[]
  for i in range(400):
   result=rules.update(i/20, .12 if i%80<4 else .31);events+=result['events']
  self.assertFalse(events)
 def test_prolonged_closure(self):
  rules=Rules()
  for i in range(60):result=rules.update(i/20,.12)
  self.assertTrue(any(e['type']=='possible_drowsiness' for e in result['events']))
 def test_visibility_and_gaps_reset_continuity(self):
  rules=Rules()
  for i in range(35):rules.update(i/20,.1)
  self.assertFalse(rules.update(2,None)['events'])
  self.assertFalse(rules.update(3,.1)['events'])
  self.assertIsNone(rules.update(3.05,None)['perclos'])
 def test_mirror_check_vs_sustained_turn(self):
  r=Rules()
  for i in range(20):result=r.update(i/20,.3,yaw=45)
  self.assertFalse(result['events'])
  r.update(1,.3,yaw=0)
  for i in range(21,100):result=r.update(i/20,.3,yaw=45)
  self.assertTrue(any(e['type']=='sustained_head_turn' for e in result['events']))
 def test_actions_require_persistence(self):
  r=Rules()
  self.assertFalse(r.update(0,signals={'possible_phone_use':True})['events'])
  r.update(.1,signals={'possible_phone_use':False})
  for i in range(4,60):result=r.update(i/20,signals={'possible_phone_use':True})
  self.assertTrue(result['events'])
 def test_track_smoothing_and_expiry(self):
  tracker=Tracker();a={'label':'person','box':[10,10,100,100]}
  self.assertFalse(tracker.update([a.copy()],0)[0]['stable'])
  tracker.update([a.copy()],.2)
  self.assertTrue(tracker.update([a.copy()],.4)[0]['stable'])
  self.assertFalse(tracker.update([a.copy()],2)[0]['stable'])
 def test_perclos_requires_coverage(self):
  r=Rules()
  for i in range(200):result=r.update(i/20,.3)
  self.assertIsNone(result['perclos'])
  for i in range(200,800):result=r.update(i/20,.3)
  self.assertEqual(result['perclos'],0)
 def test_action_continuity_suspended_without_evidence(self):
  r=Rules()
  for i in range(35):r.update(i/20,signals={'possible_phone_use':True})
  r.update(1.8)
  for i in range(40,75):result=r.update(i/20,signals={'possible_phone_use':True})
  self.assertFalse(result['events'])
 def test_pose_angle_wrap_does_not_invent_head_turn(self):
  r=Rules()
  for i in range(100):result=r.update(i/20,.3,yaw=-179,config={'neutral_yaw':179})
  self.assertFalse(result['events'])
class PulseTests(unittest.TestCase):
 def test_acquisition_and_static_rejection(self):
  self.assertEqual(estimate([])['state'],'acquiring signal')
  samples=[(i/15,np.array([100.,90.,80.])) for i in range(330)]
  self.assertEqual(estimate(samples)['state'],'poor signal')
 def test_known_synthetic_pulse(self):
  # Signal-processing check only; no human accuracy claim.
  samples=[]
  for i in range(360):
   t=i/15;p=math.sin(2*math.pi*1.2*t)
   samples.append((t,np.array([100+.15*p,90+.9*p,80+.1*p])))
  result=estimate(samples)
  self.assertEqual(result['state'],'estimate available')
  self.assertLess(abs(result['bpm']-72),4)
  self.assertTrue(result['waveform'])
 def test_sparse_sampling_rejected(self):
  samples=[(i/8,np.array([100.,90+math.sin(i),80])) for i in range(200)]
  self.assertEqual(estimate(samples)['state'],'poor signal')
if __name__=='__main__':unittest.main()
