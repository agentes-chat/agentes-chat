from pathlib import Path
import subprocess,os,json,time
root=Path('results')
root.mkdir(exist_ok=True)
osname=os.getenv('APP_PLATFORM')
def run(*args,timeout=140,check=True):
 result=subprocess.run(args,timeout=timeout,text=True,capture_output=True)
 if check and result.returncode:
  print(result.stderr[:800]);result.check_returncode()
 return result.stdout
if osname=='ios':
 device=os.getenv('DEVICE')
 def sim(verb,*args,**kwargs):return run('xcrun','simctl',verb,device,*args,**kwargs).strip()
 bundle=os.environ['BUNDLE']
 sim('launch',bundle,'-pictureWorld','team')
 cache=Path(sim('get_app_container',bundle,'data'))/'Library/Caches'
 file=cache/'measures.json'
 # Exercise the native accessibility driver for subsequent walks.
 try:
  xml=run('axe','describe-ui','--udid',device,timeout=65).strip()
  (root/'axe.json').write_text(xml)
  print("Accessibility tree characters",len(xml))
 except Exception as err:print(err)
else:
 def adb(*args,**kwargs):return run("adb",*args,**kwargs)
 adb('logcat','-c')
 adb('shell','am','start','-W','-a','android.intent.action.VIEW','-d','agenteschat:///?pictures=team/phone-chat-chats--team-workspace','chat.agentes.app.preview')
until=time.time()+520
rows=[]
while time.time()<until:
 time.sleep(3)
 try:
  if osname=='ios':
   if not file.is_file():continue
   rows=json.loads(file.read_text())
  else:
   log=adb('logcat','-d','-v','raw','-s','ReactNativeJS:I')
   rows=[json.loads(x.split('[audit] result ',1)[1]) for x in log.splitlines() if '[audit] result ' in x]
 except Exception as err:
  print("reading",str(err)[:80]);continue
 if not rows:continue
 (root/'measures.json').write_text(json.dumps(rows))
 print(len(rows),rows[-1].get('name'),rows[-1].get('event'))
 if rows[-1].get("event")=="done":break
if osname=='ios':
 sim('io','screenshot',str(root/'end.png'),check=False)
 sim('terminate',bundle,check=False)
else:
 with (root/'end.png').open('wb') as f: subprocess.run(['adb','exec-out','screencap','-p'],stdout=f)
 (root/'device.log').write_text(adb('logcat','-d','-v','raw','-s','ReactNativeJS:I','AndroidRuntime:E'))
if not rows or not rows[-1].get('ok'):raise Exception('Incomplete measurement: '+str(rows[-1:]))
print(rows[:2])
