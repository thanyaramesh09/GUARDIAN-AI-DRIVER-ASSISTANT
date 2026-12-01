import os,time,cv2,torch
from pathlib import Path
os.environ['YOLO_CONFIG_DIR']=str(Path('.runtime/ultralytics').resolve())
from ultralytics import YOLO
for modelpath in ['ai-services/driver-monitoring/models/phone-best.pt','yolov8n.pt']:
 model=YOLO(modelpath)
 image=cv2.imread('.runtime/evaluation/coco128/images/train2017/000000000536.jpg')
 model.predict(image,imgsz=640,verbose=False,device='cpu');torch.set_num_threads(2)
 people=model.predict(image,imgsz=640,conf=.3,classes=[0],verbose=False)[0]
 print('MODEL',modelpath)
 for i,box in enumerate(people.boxes):
  x0,y0,x1,y1=[int(n) for n in box.xyxy[0].tolist()];crop=image[max(0,y0-10):min(image.shape[0],y1+10),max(0,x0-25):min(image.shape[1],x1+25)]
  result=model.predict(crop,imgsz=640,conf=.1,classes=[67],verbose=False)[0]
  print('ROI',i,'PHONE',[round(float(b.conf[0]),3) for b in result.boxes])
