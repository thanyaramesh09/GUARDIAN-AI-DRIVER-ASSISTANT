import urllib.request,zipfile,io
from pathlib import Path
root=Path('.runtime/evaluation').resolve()
assets={'portrait.jpg':'https://storage.googleapis.com/mediapipe-assets/portrait.jpg','coco128.zip':'https://github.com/ultralytics/assets/releases/download/v0.0.0/coco128.zip'}
for filename,url in assets.items():
 target=root/filename
 if not target.is_file():
  with urllib.request.urlopen(url,timeout=40) as response: data=response.read(20000000)
  target.write_bytes(data)
 if filename.endswith('.zip'):
  with zipfile.ZipFile(target) as archive:
   for member in archive.infolist():
    if member.is_dir() or Path(member.filename).suffix not in ('.jpg','.txt'):continue
    dest=(root/member.filename).resolve()
    if not dest.is_relative_to(root) or member.file_size>3000000:raise ValueError('Invalid fixture archive member')
    dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(archive.read(member))
 print(filename,target.stat().st_size)
labels=root/'coco128/labels/train2017'
print('PHONE_FIXTURES',[p.stem for p in labels.glob('*.txt') if any(line.split()[0]=='67' for line in p.read_text().splitlines() if line.strip())])
