import unittest
from driver_signals import Calibration,associate_activities

def measure(ear=.3,pitch=2,yaw=1):
 return {'eyes_usable':True,'raw_ear':ear,'pitch':pitch,'yaw':yaw,'face_box':[30,20,70,60],'mouth':[50,53]}

def box(label,coords,model='phone',track=1):
 return {'label':label,'box':coords,'model':model,'track_id':track,'stable':True,'confidence':.9,'model_version':'explicit-test-fixture'}

class CalibrationTests(unittest.TestCase):
 def test_automatic_open_eye_baseline_and_threshold(self):
  c=Calibration()
  for i in range(65):result=c.update(i/20,measure(),{},.05)
  self.assertEqual(result['state'],'ready')
  self.assertAlmostEqual(result['ear_threshold'],.216,places=3)
 def test_narrow_but_open_eyes_can_calibrate(self):
  c=Calibration()
  for i in range(65):result=c.update(i/20,measure(.14),{},.05)
  self.assertEqual(result['state'],'ready');self.assertAlmostEqual(result['ear_threshold'],.1008,places=3)
 def test_closed_eyes_do_not_calibrate_as_open(self):
  c=Calibration()
  for i in range(120):result=c.update(i/20,measure(.09),{},.9)
  self.assertEqual(result['state'],'calibrating');self.assertIsNone(result['ear_threshold'])
 def test_obscured_eyes_suspend_and_recalibrate_is_immediate(self):
  c=Calibration()
  for i in range(65):c.update(i/20,measure(),{},.05)
  self.assertEqual(c.update(3.3,measure(),{'eyes_obscured':True},.05)['state'],'suspended')
  self.assertEqual(c.update(3.4,measure(),{'calibration_epoch':1},.05)['state'],'calibrating')
 def test_missing_face_resets_unfinished_calibration(self):
  c=Calibration()
  for i in range(40):c.update(i/20,measure(),{},.05)
  c.update(2,None,{})
  self.assertEqual(c.update(2.05,measure(),{},.05)['progress'],0)

class TimedEvidenceTests(unittest.TestCase):
 def test_cached_object_cannot_fulfil_time_persistence_alone(self):
  from temporal import Rules
  rules=Rules()
  for i in range(80):result=rules.update(i/20,signals={'possible_phone_use':{'active':True,'observed_at':0}})
  self.assertFalse(result['events'])
  self.assertEqual(result['signal_durations']['possible_phone_use'],0)
 def test_new_supporting_frames_advance_action_duration(self):
  from temporal import Rules
  rules=Rules()
  for i in range(80):result=rules.update(i/20,signals={'possible_phone_use':{'active':True,'observed_at':int(i/10)/2}})
  self.assertTrue(any(event['type']=='possible_phone_use' for event in result['events']))

class AssociationTests(unittest.TestCase):
 def run_rule(self,extras,hands=None,seat=None,fresh=True):
  boxes=[box('person',[20,0,80,100])]+extras
  return associate_activities(boxes,hands or [],measure(),seat or [0,0,1,1],(100,100,3),{'phone':True,'smoking':True,'containers':True,'sharp':True},fresh)
 def test_mounted_phone_without_interaction_is_not_phone_use(self):
  signals,evidence,states=self.run_rule([box('cell phone',[60,78,75,98],track=2)])
  self.assertFalse(signals['possible_phone_use']);self.assertIn('unconfirmed',states['possible_phone_use']['state'])
 def test_phone_overlapping_driver_hand_is_supported_evidence(self):
  signals,evidence,states=self.run_rule([box('cell phone',[60,78,75,98],track=2)],[[[65,85],[67,87]]])
  self.assertTrue(signals['possible_phone_use']);self.assertEqual(evidence['possible_phone_use']['track_ids'],[2])
 def test_passenger_phone_outside_driver_region_rejected(self):
  signals,_,_=self.run_rule([box('cell phone',[85,40,98,70],track=2)],[[[90,60]]],[0,0,.75,1])
  self.assertFalse(signals['possible_phone_use'])
 def test_gesture_alone_is_not_smoking_and_container_alone_is_not_drinking(self):
  signals,_,_=self.run_rule([box('bottle',[45,45,60,65],track=2)])
  self.assertFalse(signals['possible_drinking_action']);self.assertFalse(signals['possible_smoking'])
 def test_cigarette_near_mouth_and_container_with_hand(self):
  signals,_,_=self.run_rule([box('cigarette',[45,49,55,56],'smoking',2),box('bottle',[48,44,58,70],track=3)],[[[54,62]]])
  self.assertTrue(signals['possible_smoking']);self.assertTrue(signals['possible_drinking_action'])
 def test_old_object_results_cannot_generate_fresh_behavior(self):
  signals,_,_=self.run_rule([box('cell phone',[60,30,80,60],track=2)],[[[65,50]]],fresh=False)
  self.assertFalse(any(signals.values()))
 def test_unstable_phone_cannot_trigger(self):
  phone=box('cell phone',[60,30,80,60],track=2);phone['stable']=False
  signals,_,_=self.run_rule([phone],[[[65,50]]]);self.assertFalse(signals['possible_phone_use'])
if __name__=='__main__':unittest.main()
