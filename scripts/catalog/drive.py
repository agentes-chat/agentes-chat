"""Narrow a cold Android frame to the native views mounted in the tab."""
from gestures import adb,sh,PKG,OUT,note,sp,time
import json,re
def measure(label,mode):
    sh(f'am force-stop {PKG}; pm clear {PKG}')
    note('measure',label)
    adb('logcat','-c')
    sh('am start -W -n',PKG+'/.MainActivity','-a android.intent.action.VIEW -d','agenteschat:///?variant='+mode)
    deadline=time.monotonic()+112
    profile=trace=screen=False
    while time.monotonic() < deadline:
        time.sleep(.4)
        log=adb('logcat','-d','-v','raw','-s','ReactNativeJS:I','AndroidRuntime:E')
        if '[perf] tour.done ' in log or 'FATAL EXCEPTION:' in log:break
        if label=='sample' and '[perf] tour.tab.activity' in log and not profile:
            note("trace",sh('am profile start --sampling 1500',PKG,'/data/local/tmp/cold.trace',check=False)[:80])
            profile=True
        if label=='trace' and '[perf] tour.tab.activity' in log and not trace:
            note("atrace",sh('atrace --async_start -a',PKG,'-b 16384 gfx view wm am dalvik res',check=False)[:80])
            trace=True
        if '[perf] tour.tab.drive' in log and not screen:
            with (OUT/(label+'.png')).open('wb') as f:sp.run(['adb','exec-out','screencap','-p'],stdout=f,timeout=10)
            screen=True
        if '[perf] tour.tab.chats' in log:break
    if profile:
        sh('am profile stop',PKG,check=False)
        adb('pull','/data/local/tmp/cold.trace',str(OUT/'cold.trace'),check=False)
    if trace:
        with (OUT/'atrace.txt').open('wb') as f:sp.run(['adb','exec-out','atrace','--async_stop','-a',PKG,'gfx','view','wm','am','dalvik','res'],stdout=f,timeout=30)
    (OUT/(label+'.log')).write_text(log)
    raw=adb('logcat','-d','-v','threadtime')
    (OUT/(label+'.full')).write_text('\n'.join(x for x in raw.splitlines() if any(y in x for y in ["ReactNativeJS","Davey!","Choreographer","GLConsumer","tes.app.preview","tes.app.previe","SkiaTextureView","ReactNative","SurfaceView"])))
    sh('am force-stop',PKG)
    if '[perf] tour.tab.drive' in log:
        v=json.loads(next(r for r in log.splitlines() if '[perf] tour.tab.drive' in r).split('tour.tab.drive ')[1])
        note('sample',label,v['ui'],v['js'])
    else:note('incomplete',label,log[-140:])
for key in ['full','body','menu','grid','tiles','folders','search','chips','control','trace','sample']:
    measure(key,'full' if key in ['control','sample','trace'] else key)
