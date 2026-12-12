"""Use the app's own tour, ABBA on each theme, no recorder, fresh install each time."""
from gestures import adb, sh, PKG, OUT, install, note
import os, time
assert os.getenv('BEFORE_APK') and os.getenv('APK')
sh('settings put system show_touches 0')
def measure(version,theme,number):
    name=f'{version}-{theme}-{number}'
    install(version)
    note('measure',name)
    adb('logcat','-c')
    sh('am start -W -n',PKG+'/.MainActivity')
    deadline=time.monotonic()+180
    while time.monotonic() < deadline:
        time.sleep(2)
        log=adb('logcat','-d','-v','raw','-s','ReactNativeJS:I','AndroidRuntime:E')
        if '[perf] tour.done ' in log or 'FATAL EXCEPTION:' in log:break
    sh('am force-stop',PKG)
    (OUT/(name+'.log')).write_text(log)
    report=[r for r in log.splitlines() if '[perf] chatPush ' in r]
    note('done',name,len(report),'samples',len(log))
    if '[perf] tour.done 12' not in log or len(report)!=3:
        note('incomplete',name,log[-650:])
        raise ValueError(name)
for theme in ['light','dark']:
    note('theme',sh('cmd uimode night '+('yes' if theme=='dark' else 'no')))
    time.sleep(2)
    for i,version in enumerate(['before','after','after','before']):measure(version,theme,1+i//2)
