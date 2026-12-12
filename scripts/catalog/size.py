from pathlib import Path
import json,os,subprocess as sp,time,shlex
rows=json.loads((Path(os.environ['RUNNER_TEMP'])/'targets.json').read_text())
large = os.environ['MODE']=='size'
keep=json.loads(Path("scripts/catalog/samples.json").read_text()) if large else Path("scripts/catalog/specific.txt").read_text().split()
out=Path("results/light")
out.mkdir(parents=True,exist_ok=True)
def adb(*cmd,check=True,timeout=100):
 result=sp.run(["adb",*cmd],capture_output=True,timeout=timeout,text=True)
 if check and result.returncode:print(result.stderr[:500]);result.check_returncode()
 return result.stdout
def sh(*cmd,**kw):return adb("shell",*cmd,**kw)
pkg='chat.agentes.app.preview'
if os.environ['MODE']=='size':
 sh('settings put system font_scale 2.0')
 time.sleep(7)
sh('settings put secure show_ime_with_hard_keyboard 0')

sh('cmd uimode night no')
print("font scale",sh('settings get system font_scale'),sh('wm size'),sh('wm density'))
def check_launcher():
 # On an overloaded AVD Android sometimes displays a system alert for its home screen after changing font size.
 # The test must fail on any such alert for the app itself.
 for attempt in range(3):
  focus=sh("dumpsys window | grep -E 'mCurrentFocus|Application Not Responding|Application Error' | head -8",check=False)
  print(focus[:210])
  if not any(tag in focus.lower() for tag in ['not responding','application error','anr','launcher','application_status','android:id/alerttitle']):
   return
  tree=sh('uiautomator dump --compressed /sdcard/sys-window.xml && cat /sdcard/sys-window.xml',check=False,timeout=24)
  if "Pixel Launcher isn" in tree:
   import xml.etree.ElementTree as ET,re
   node=next(n for n in ET.fromstring(tree[tree.index('<?xml'):]).iter('node') if n.get('text')=='Wait')
   x,y,r,b=map(int,re.findall('[0-9]+',node.get('bounds')))
   sh(f'input tap {(x+r)//2} {(y+b)//2}')
   time.sleep(2)
  elif 'responding' in tree or 'keeps stopping' in tree:raise RuntimeError(focus)
  else:return
for appearance in (['light'] if large else ['light','dark']):
 out=Path('results')/appearance
 out.mkdir(parents=True,exist_ok=True)
 sh('cmd uimode night '+('no' if appearance=='light' else 'yes'))
 time.sleep(1.3)
 world=None
 for row in rows:
  key=row['id']
  if key not in keep:continue
  began=time.time()
  dest=out/key
  meta={'id':key,'world':row['world'],'theme':appearance}
  try:
   if world!=row['world']:
    sh('am force-stop',pkg)
    sh('pm clear',pkg)
    sh('pm grant',pkg,'android.permission.POST_NOTIFICATIONS')
    world=row['world']
   elif key.startswith('phone-chat-') or row.get('cold') or row.get('sheet'):sh('am force-stop',pkg)
   adb('logcat','-c')
   sh('am start -W -a android.intent.action.VIEW -d',shlex.quote(row['link']),pkg)
   settled=False
   while time.time()-began<70:
    time.sleep(.33)
    log=adb('logcat','-d','-v','raw','-s','ReactNativeJS:I','AndroidRuntime:E')
    if '[pictures] settled '+world+'/'+key+' errors=0' in log:
     settled=True; break
    if ('[pictures] stuck ' in log or '[pictures] error ' in log or 'FATAL EXCEPTION' in log):break
   time.sleep(3.5 if key.startswith("phone-onboarding-") else 1.35)
   if not settled:
    dest.with_suffix('.log').write_text(log);world=None
   meta['ok']=settled
   check_launcher()
   with dest.with_suffix('.png').open('wb') as f:sp.run(['adb','exec-out','screencap','-p'],stdout=f,check=True,timeout=30)
   if key in ['phone-chat-chats--team-workspace','phone-files-drive--loaded','phone-agents-agents--loaded','phone-work-search--start','phone-work-inbox--everything']:
    nav=sh('uiautomator dump --compressed /sdcard/visit.xml && cat /sdcard/visit.xml',check=False,timeout=15)
    dest.with_suffix('.xml').write_text(nav)
  except Exception as err:
   meta.update(ok=False,error=str(err)[:250])
   world=None
  meta['elapsed']=round(time.time()-began,3)
  print(meta)
  with open('results/visits.jsonl','a') as f:f.write(json.dumps(meta)+'\n')
