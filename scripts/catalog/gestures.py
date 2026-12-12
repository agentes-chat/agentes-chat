"""Walk the sample team as a user would, through UIAutomator or the iOS accessibility tree."""
from pathlib import Path
import json, os, re, shlex, signal, subprocess as sp, sys, time, traceback
import xml.etree.ElementTree as ET
from dataclasses import dataclass

IOS = os.environ.get("APP_PLATFORM") == "ios"
DEVICE = os.environ.get("DEVICE", "")
PKG = os.environ.get("BUNDLE", "chat.agentes.app.preview")
OUT = Path("results")
OUT.mkdir(exist_ok=True)
START = time.monotonic()
def stamp():
    return round(time.monotonic() - START, 2)
def run(*args, timeout=90, check=True):
    r=sp.run(args, capture_output=True, timeout=timeout, text=True)
    if check and r.returncode: raise RuntimeError(str(args[:3])+" "+r.stderr[-400:])
    return r.stdout.strip()
def sim(command,*args,**kw):
    return run("xcrun","simctl",command,DEVICE,*args,**kw)
def adb(*args,**kw):return run('adb',*args,**kw)
def sh(*args,**kw):return adb("shell",*args,**kw)
def note(*parts):
    line=' '.join(map(str,[stamp(), *parts]))
    print(line[:140], flush=True)
    with (OUT/'walk.txt').open('a') as f: print(line,file=f)
def start_axe():
    import select
    global broker
    broker=sp.Popen(['axe','serve','--udid',DEVICE],text=True,stdin=sp.PIPE,stdout=sp.PIPE,bufsize=1,stderr=open(OUT/'axe.log','a'))
    if not select.select([broker.stdout],[],[],150)[0]:raise TimeoutError("AXe did not start")
    line=broker.stdout.readline()
    note('serve',line[:240])
    if not line:raise RuntimeError("AXe exited")
def axe(*cmd):
    import select
    broker.stdin.write(shlex.join(cmd)+'\n')
    broker.stdin.flush()
    if not select.select([broker.stdout],[],[],125)[0]:raise TimeoutError("AXe timeout "+cmd[0])
    ans=json.loads(broker.stdout.readline())
    if ans.get("didError"): raise RuntimeError(str(ans.get("error"))[:300])
    return ans.get("data",{}).get("result",ans)
def snap(name):
    dest=OUT/(name+'.png')
    if IOS:
        try:axe("screenshot","--output",str(dest.resolve()))
        except Exception as e:note(e);sim("io","screenshot",str(dest),check=False)
    else:
        dest.write_bytes(sp.check_output(['adb','exec-out','screencap','-p'],timeout=40))
    note('frame',name)
@dataclass
class Item:
    name:str
    kind:str
    x:float
    y:float
    w:float
    h:float
    selected:bool=False
    def tap(self):
        x,y=round(self.x+self.w/2),round(self.y+self.h/2)
        note("tap",self.name,x,y)
        if IOS:axe("tap","-x",str(x),"-y",str(y))
        else:sh('input','tap',str(x),str(y))
        time.sleep(.78)
def nodes(raw):
    if isinstance(raw,list):
        for n in raw:yield from nodes(n)
    elif isinstance(raw,dict):
        f=raw.get("frame")
        if f and isinstance(f,dict):
            name=raw.get('AXLabel') or raw.get('label') or raw.get('AXValue') or raw.get("value") or raw.get("AXUniqueId") or ""
            yield Item(str(name),raw.get("type",""),f['x'],f['y'],f['width'],f['height'])
        for v in raw.values():yield from nodes(v)
def tree(name):
    if IOS:
        raw=axe("describe-ui","--minimal-keys")
        (OUT/(name+'.json')).write_text(json.dumps(raw))
        items=list(nodes(raw))
    else:
        raw=sh('uiautomator dump --compressed /sdcard/walk.xml && cat /sdcard/walk.xml')
        xml=raw[raw.index('<?xml'):]
        (OUT/(name+'.xml')).write_text(xml)
        items=[]
        for e in ET.fromstring(xml).iter("node"):
            if e.get("package")!=PKG:continue
            x,y,x1,y1=map(int,re.findall(r'-?\d+',e.get('bounds')))
            label=e.get('content-desc') or e.get('text') or e.get('hint') or ''
            items.append(Item(label,e.get("class").split('.')[-1],x,y,x1-x,y1-y,e.get('selected')=='true' or e.get('checked')=='true'))
    (OUT/(name+'.txt')).write_text('\n'.join(str(i) for i in items if i.name or i.kind in ('EditText','TextField','SearchField')))
    note('tree',name,len(items))
    return [i for i in items if i.w>0 and i.h>0]
def find(items, pattern, kind=''):
    matches=[n for n in items if re.match(pattern,n.name,re.I) and re.search(kind,n.kind,re.I)]
    if not matches:raise AssertionError("Missing "+pattern+" "+kind)
    return matches[0]
def wait(name,pattern,kind=''):
    end=time.monotonic()+(27 if IOS else 18)
    while True:
        try:return find(tree(name),pattern,kind)
        except (ValueError,RuntimeError,AssertionError) as err:
            if time.monotonic()>=end:
                snap(name+'-failed');raise
            note("retry",str(err)[:90]);time.sleep(.9)
def click(name, pattern, kind=''):
    wait(name,pattern,kind).tap()
def back(name):
    if IOS:click(name,'^(Close|Back|Chats|Done|Cancel)$','Button')
    else:sh("input keyevent 4");time.sleep(.72)
def text(s):
    if IOS:axe('type',s)
    else:sh("input text",s)
    time.sleep(1.1)
def keyboard(label,expected):
    end=time.monotonic()+12
    while True:
        dump=sh('dumpsys input_method')
        flags=re.findall(r'\b(?:mInputShown|mIsInputViewShown|isInputViewShown)=(true|false)',dump)
        if flags:
            shown=flags[0]=='true'
        else:
            wm=sh('dumpsys window')
            shown=bool(re.search(r'(?:type=ime|ITYPE_IME).*?visible=true',wm))
        if shown==expected or time.monotonic()>end:break
        time.sleep(.48)
    note('keyboard',label,flags[:7],shown)
    (OUT/('keyboard-'+label+'.log')).write_text(dump)
    return shown
def launch():
    if IOS:
        sim("terminate",PKG,timeout=45,check=False)
        sim('launch',PKG,'-pictureWorld','team',timeout=220)
    else:
        sh("am force-stop",PKG)
        sh("am start -W -a android.intent.action.VIEW -d 'agenteschat:///?pictures=team/phone-chat-chats--team-workspace'",PKG)
    time.sleep(4.1)
def section(place):
    if IOS:
        click(place+"-dock",'^Go to')
        snap(place+'-places')
    click(place+'-open','^'+place+'($|,)',"Button|MenuItem" if IOS else "FrameLayout")
    time.sleep(.8)
def walk_new():
    wait('00-chats','^New$','Button')
    start=tree('00-chats')
    snap('00-chats')
    new=find(start,'^New$','Button')
    avatar=find(start,'^You($|,)',"Button")
    filt=find(start,"^Show chats","Button")
    assert avatar.x+avatar.w < filt.x and filt.x+filt.w <= new.x+1, f"Wrong alignment: {avatar} {filt} {new}"
    if not IOS:assert new.w>=96 and new.h>=96 and avatar.w>=96 and avatar.h>=96
    new.tap()
    snap('01-new')
    wait('01-new','^Agent($|,)')
    if IOS:wait("01-new","^Close","Button")
    back('new-back')
    wait('02-return','^New$','Button')
def walk_search():
    if IOS:click('03-search','.*','SearchField|TextField')
    else:
        section('Search')
        click('03-search','.*','EditText')
    time.sleep(1.1)
    snap('04-search-ready')
    text('weekly')
    snap('05-weekly')
    wait('05-weekly','.*weekly report')
    if IOS:
        file=Path(sim("get_app_container",PKG,"data"))/'Library/Caches/requests.json'
        if file.exists():(OUT/'weekly.json').write_bytes(file.read_bytes())
    if not IOS:
        assert keyboard('first',True), 'No keyboard on tap'
        back('hide-keyboard')
        hidden=not keyboard('hidden',False)
        snap('06-hidden')
        assert hidden,'Keyboard still up after Back' 
        click('06-hidden','^Clear search$')
        restored=keyboard('restored',True)
        snap('07-cleared')
        assert restored, "Clearing after Back must bring the keyboard back"
        text('ada')
        wait('08-ada','^Ada($|,|\\.)')
        snap('08-ada')
        back('hide-keyboard')
        click('09-reset','^Cancel$')
    else:
        click('06-clear','^Clear text|^Clear search')
        snap('07-cleared')
        text('ada')
        snap('08-ada')
        click('09-reset','^Close$')
    wait('09-ended','^New$' if IOS else '^From')
def walk_drive():
    section("Drive")
    snap("10-drive")
    items=tree('10-drive')
    first=find(items,'^All$','Button')
    find(items,'^Documents$','Button').tap()
    snap('11-documents')
    selected=tree('11-documents')
    after=find(selected,'^All$','Button')
    assert abs(first.x-after.x)<2, 'The first chips moved'
    for label in ('All','Documents','Spreadsheets'):
        a,b=[find(nodes,'^'+label+'$','Button') for nodes in (items,selected)]
        note('bounds',label,a.x,a.w,b.x,b.w)
        assert abs(a.x-b.x)<1.1 and abs(a.w-b.w)<1.1,'Drive chips shifted on selection: '+label
    if not IOS:assert find(selected,'^Documents$','Button').selected and not after.selected
    find(selected,'^Spreadsheets$','Button').tap()
    snap('12-sheets')
    tree('12-sheets')
    click('13-create-file','^Make a new file')
    snap('13-create-file')
    wait('14-drive-menu','.*[Ff]older')
    if not IOS:back('drive-menu-back')
def walk_agents():
    section("Agents")
    snap("15-agents")
    click('15-agents','^Create agent')
    snap("16-create-agent")
    wait('16-create-agent','^From scratch')
    back('17-agent-back')
    wait('17-agents','^In progress')
def walk_inbox():
    section("Inbox")
    snap("18-inbox")
    click('18-inbox','^Filter notifications')
    snap("19-filter")
    tree('19-filter')
    if not IOS:back('inbox-back')
def walk_chat():
    click('20-chats','^eng($|,|\\.)')
    snap("21-conversation")
    wait('21-conversation','.*[Mm]essage #?eng|.*[Ll]ogin 401')
    back('chat-back')
    wait('22-chats','^New$','Button')
def entry(label,fn):
    try:
        fn()
        note("PASS",label)
        return True
    except Exception as err:
        note("FAIL",label,str(err)[:240])
        try:
            tree("failed-"+label)
            snap("failed-"+label)
        except Exception as capture:note('capture error',str(capture)[:200])
        traceback.print_exc()
        return False
def main():
    global OUT
    root=OUT
    if not IOS:
        sh("settings put secure show_ime_with_hard_keyboard 1")
        sh("settings put global hide_error_dialogs 1")
        adb("logcat","-c")
    for version in ['after']:
        OUT=root/version
        OUT.mkdir(exist_ok=True)
        note("starting")
        launch()
        if IOS:
            start_axe()
            note("ping",str(axe("ping"))[:180])
        wait('initial','^Recent')
        if IOS:
            first=tree('00-intro')
            note('first',[(a.kind,a.name[:40]) for a in first if a.name][:22])
        for name,fn in [('new',walk_new),('search',walk_search),('drive',walk_drive),('agents',walk_agents),('inbox',walk_inbox),('chat',walk_chat)]:
            if name!='new' and (IOS or name=='chat' or not ok):
                launch()
                wait('restart','^Recent')
            ok=entry(name,fn)
        if IOS:
            file=Path(sim("get_app_container",PKG,"data"))/'Library/Caches/requests.json'
            if file.exists():(OUT/'requests.json').write_bytes(file.read_bytes())
            broker.stdin.close()
        else:
            log=adb("logcat","-d","-v","raw","-s","ReactNativeJS:I","AndroidRuntime:E")
            (OUT/'device.log').write_text(log)
if __name__=="__main__":
    main()
