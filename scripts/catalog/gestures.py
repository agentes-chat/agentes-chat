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
    if not select.select([broker.stdout],[],[],135)[0]:
        # The broker will otherwise send a late result to the next command. Reconnect and read the app afresh.
        broker.terminate()
        try:broker.wait(timeout=15)
        except sp.TimeoutExpired:broker.kill();broker.wait()
        start_axe()
        raise TimeoutError("AXe timeout "+cmd[0])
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
        if IOS:
            try:axe("tap","-x",str(x),"-y",str(y))
            except RuntimeError as e:
                if "rejectedBeforeInput" in str(e):
                    note("AXe sent no input, confirming the same target",self.name)
                    time.sleep(1)
                    if self not in tree("refused-"+str(stamp())):raise
                    axe("tap","-x",str(x),"-y",str(y))
                elif "inputFailed" in str(e):
                    # AXe can interrupt a touch after UIKit accepts it. Never send it twice:
                    # read the current UI and require the next screen's exact postcondition.
                    note("AXe input interrupted, checking the result",self.name)
                    tree("interrupted-"+str(stamp()))
                else:raise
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
        if not any(nodes(raw)):
            note("empty iOS tree, re-reading",str(raw)[:60])
            time.sleep(.7)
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
def text(s, *, use_keys=False):
    if IOS and (s=="zzqfern" or use_keys):
        # On the miss path use the actual soft keys, and read the field after typing.
        field=tree('soft-keyboard-'+str(stamp()))
        keys=[n for n in field if n.kind=='Button' and n.y>530]
        for ch in s:find(keys,'^'+ch+'$','Button').tap()
        time.sleep(.7)
        raw=axe('describe-ui','--minimal-keys')
        fields=[]
        def values(row):
            if isinstance(row,list):
                for x in row:values(x)
            elif isinstance(row,dict):
                if row.get('type') in ('TextField','SearchField'):fields.append(row.get('AXValue') or row.get('value') or '')
                for x in row.values():values(x)
        values(raw)
        note('typed via keyboard',str(fields))
        check(any(s.lower()==str(f).lower() for f in fields),'exact-query')
    elif IOS:axe('type',s)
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
def launch(world='team'):
    if IOS:
        try:
            sim("terminate",PKG,timeout=70,check=False)
        except sp.TimeoutExpired:
            note("simctl slow to stop the last run")
        sim('launch',PKG,'-pictureWorld',world,timeout=280)
    else:
        sh("am force-stop",PKG)
        sh(f"am start -W -a android.intent.action.VIEW -d 'agenteschat:///?pictures={world}/phone-chat-chats--team-workspace'",PKG)
    time.sleep(4.1)
def section(place):
    if IOS:
        click(place+"-dock",'^Go to')
        snap(place+'-places')
    click(place+'-open','^'+place+'($|,)',"Button|MenuItem" if IOS else "FrameLayout")
    time.sleep(.8)
def screen(name, pattern, kind=''):
    node=wait(name,pattern,kind)
    # Animations can start while the hierarchy is already populated, especially UIKit sheets.
    time.sleep(.78)
    snap(name)
    return node

def check(ok,label,*values):
    note('OK' if ok else 'DEFECT',label,*values)
    if not ok:problems.append(label)

def toolbar(items,create,filter_name=None):
    avatar=find(items,r'^You($|,)',"Button")
    button=find(items,create,"Button")
    scale=1 if IOS else int(sh('wm density').split(':')[-1])/160
    edge=402 if IOS else int(sh('wm size').split(':')[-1].split('x')[0])/scale
    right=(button.x+button.w)/scale
    check(avatar.x/scale<32 and right>edge-32 and abs(button.y+button.h/2-avatar.y-avatar.h/2)<2,
          'menu-left-create-right',avatar,button)
    if filter_name:
        try:
            filt=find(items,filter_name,"Button")
            check(avatar.x+avatar.w < filt.x and filt.x+filt.w <= button.x+1,'filter-order',filt)
        except AssertionError:
            check(False,'filter-order')
    if not IOS:
        check(min(button.w,button.h,avatar.w,avatar.h)>=48*scale,'android-touch-targets')
    return button

def walk_profile():
    wait('00-chats','^New$','Button')
    start=tree('00-chats')
    snap('00-chats')
    toolbar(start,'^New$','^Show chats')
    find(start,'^You($|,)',"Button").tap()
    screen('00a-profile','^Settings($|,|[.])','Button')
    click('00a-profile','^Settings($|,|[.])','Button')
    screen('00b-settings','^AI and usage')
    tree("00b-settings")
def walk_usage():
    click('00c-profile','^You($|,)','Button')
    click('00d-you','^Settings($|,|[.])','Button')
    usage=wait('00e-settings','^AI and usage','Button')
    if IOS and usage.y+usage.h>=860:
        axe("swipe","--start-x","215","--start-y","730","--end-x","215","--end-y","374","--duration","0.4")
        time.sleep(1)
        usage=wait('00e-settings','^AI and usage','Button')
    usage.tap()
    screen('00f-summary','^Summary$')
    summary=tree('00f-summary')
    person=find(summary,'^People$')
    total=find(summary,'^Summary$')
    if IOS:check(person.kind==total.kind=='Button','focus-usage-segments')
    check(abs(person.h-total.h)<=1 and abs(person.y-total.y)<=1,'aligned-usage-controls')
    check(abs(person.w-total.w)<=1.5 and min(person.w,total.w)>=(135 if IOS else 270),'even-usage-tabs',person,total)
    person.tap()
    screen('00g-people','.*Usage by person|.*See what each person')
    now=tree('00g-people')
    people=find(now,'^People$')
    check(any("When someone talks to an agent" in n.name for n in now),'people-empty-explained')
    check(abs(people.x-person.x)<=1 and abs(people.w-person.w)<=1, 'stable-usage-switch',person,people)
    find(now,'^Summary$').tap()
    screen('00h-summary','.*How much was used|.*All good')
def walk_new():
    click("chats-new",'^New$','Button')
    screen('01-new','^Agent($|,)')
    if IOS:wait("01-new","^Close","Button")
    back('new-back')
    wait('02-return','^New$','Button')
def walk_recipient():
    click('01b-open','^New$','Button')
    wait('01b-field','^Agent($|,)')
    time.sleep(.65)
    click('01b-field','.*','TextField|EditText')
    time.sleep(.65)
    if not IOS:check(keyboard('recipient',True),'recipient-keyboard')
    text('ada')
    screen('01c-suggest','^Ada($|,|[.])','Button')
    click('01c-suggest','^Ada($|,|[.])','Button')
    screen('01d-message','.*weekly report|.*Message Ada|.*Merge PR|.*type a message')
    tree('01d-message')
def walk_search():
    if IOS:click('03-search','.*','SearchField|TextField')
    else:
        section('Search')
        click('03-search','.*','EditText')
    time.sleep(1.1)
    snap('04-search-ready')
    text('weekly')
    screen('05-weekly','.*weekly report')
    if IOS:
        file=Path(sim("get_app_container",PKG,"data"))/'Library/Caches/requests.json'
        if file.exists():(OUT/'weekly.json').write_bytes(file.read_bytes())
    else:
        check(keyboard('first',True),'keyboard-first')
        back('hide-keyboard')
        check(not keyboard('hidden',False),'keyboard-hidden')
        snap('06-hidden')
        click('06-hidden','^Clear search$')
        restored=keyboard('restored',True)
        snap('07-cleared')
        check(restored,'keyboard-restored')
        if not restored:click('07-recover','.*','EditText')
    if IOS:
        click('06-clear','^Clear text|^Clear search')
        snap('07-cleared')
    text('ada')
    screen('08-ada','^Ada($|,|[.])','Button')
    if not IOS:
        back('hide-keyboard')
        click('09-reset','^Cancel$')
    else: click('09-reset','^Close$')
    wait('09-ended','^New$' if IOS else '^From')

def walk_missing():
    if IOS:click('30-search','.*','SearchField|TextField')
    else:
        section('Search')
        click('30-search','.*','EditText')
    time.sleep(1.1)
    text('zzqfern')
    title=screen('31-no-match','^Nothing for .*zzqfern')
    if not IOS:
        back('31-hide')
        check(not keyboard('31-hidden',False),'empty-keyboard-hidden')
    # Only the action below the explanation, not the search bar's own clear affordance.
    items=tree('31-no-match')
    title=find(items,'^Nothing for .*zzqfern')
    actions=[n for n in items if n.name=='Clear search' and n.kind=='Button' and n.y >= title.y+title.h]
    distinct={(round(n.x),round(n.y)) for n in actions}
    check(len(distinct)==1,'one-panel-action',len(distinct))
    if not actions:raise AssertionError('Missing panel action')
    actions[0].tap()
    if not IOS:check(keyboard('32-restored',True),'empty-keyboard-restored')
    screen('32-cleared','^From($|,| )')
    check(not any('zzqfern' in row.name.lower() for row in tree('32-checked')),'empty-query-removed')
    text('ada',use_keys=True)
    screen('33-retried','^Ada($|,|[.])','Button')

def menu_item(name,pattern,position):
    # Some native context menus live in their own UIWindow. Query that window at its row centre.
    items=tree(name)
    try:target=find(items,pattern)
    except AssertionError:
        if not IOS:raise
        x,y=250,109+position*42
        try:
            hit=axe("describe-ui","--point",f"{x},{y}")
            (OUT/(name+'-point.json')).write_text(json.dumps(hit))
            target=find(list(nodes(hit)),pattern)
        except Exception as ex:
            note('overlay tap on iPhone 17, validate by resulting screen',str(ex)[:80])
            target=Item(pattern,'MenuItem',x-1,y-1,2,2)
    target.tap()

def walk_drive():
    section("Drive")
    screen("10-drive","^Documents$")
    items=tree('10-drive')
    if not IOS:toolbar(items,'^Make a new file')
    find(items,'^Documents$','Button').tap()
    screen('11-documents','.*[Cc]heckout')
    selected=tree('11-documents')
    for label in ('All','Documents','Spreadsheets'):
        a,b=[find(ns,'^'+label+'$','Button') for ns in (items,selected)]
        check(abs(a.x-b.x)<1.1 and abs(a.w-b.w)<1.1,'stable-'+label,a.x,a.w,b.x,b.w)
    if not IOS:check(find(selected,'^Documents$','Button').selected and not find(selected,'^All$','Button').selected, 'selected-documents')
    find(selected,'^Spreadsheets$','Button').tap()
    screen('12-sheets','^Clear filters|^Nothing with')
    empty=tree('12-sheets')
    chip=find(empty,'^Spreadsheets$','Button')
    clear=find(empty,'^Clear filters$')
    check(any('Try another search' in n.name for n in empty),'drive-explains-no-results')
    check(clear.y-chip.y-chip.h>(100 if IOS else 200),'drive-empty-below-filters')
    clear.tap()
    screen('12b-restored','^Reports|^Archive')
    check(not any(n.name=='Clear filters' for n in tree('12b-restored')),'drive-clear-restores-list')
    click('13-create-file','^Make a new file')
    time.sleep(1)
    snap('13-create-file')
    menu_item("14-drive-menu",'.*New folder',4)
    screen("14a-folder-form",'^New folder|Folder name|^Name$')
    wait('14a-folder-form','.*','TextField|TextArea|EditText')
def walk_drivequery():
    section("Drive")
    click("88-field","^Search the Drive","TextField|EditText")
    time.sleep(1.1)
    text("zzqfern")
    screen("89-none","^Clear filters")
    if IOS:find(tree("89-typing"),"^space$|^q$","Button")
    click("89-reset","^Clear filters")
    screen("90-files","^Reports|^Archive")
    items=tree('90-files')
    check(not any(n.name.lower() in ('clear filters','zzqfern') for n in items),'drive-query-cleared')
    if IOS:
        # While the keyboard is still up, tap a child of the nested horizontal scroller.
        find(items,"^space$|^q$","Button")
        find(items,"^Spreadsheets$").tap()
        screen("90a-sheets","^Clear filters")
        keys=tree("90a-selected")
        find(keys,"^space$|^q$","Button")
        check(not any(n.name in ('Reports','Archive') for n in keys),'one-tap-filter-with-keyboard')
        find(keys,"^Clear filters$").tap()
        screen("90b-restored","^Reports|^Archive")
        check(not any(n.name=='Clear filters' for n in tree("90b-check")),'reset-after-keyboard-filter')
def walk_agents():
    section("Agents")
    screen("15-agents","^In progress")
    if not IOS:toolbar(tree("15-agents"),'^Create agent')
    click('15-agents','^Create agent')
    screen("16-create-agent",'^From scratch')
    back('17-agent-back')
    wait('17-agents','^In progress')
def walk_inbox():
    section("Inbox")
    screen("18-inbox","^Ada")
    if not IOS:toolbar(tree("18-inbox"),'^New$','^Filter notifications')
    click('18-inbox','^Filter notifications')
    time.sleep(1)
    snap("19-filter")
    menu_item('19-filter','^Unread$',3)
    screen('19a-unread','.*Login 401|.*replied in the thread')
    after=tree('19a-unread')
    # All three fixture notices have readAt=null, including both waiting requests.
    check(any(n.name=='Unread' for n in after),'inbox-unread-selected')
    check(not any(n.name in ('Mark as read','Done') for n in after),'inbox-hides-swipe-actions')
    click('19b-choose','^Filter notifications')
    time.sleep(.92)
    menu_item('19b-choose','^Waiting on you$',1)
    screen('19c-waiting','^Atlas wants|.*The fix is ready and reviewed')
    waiting=tree('19c-waiting')
    check(not any('Login 401' in n.name for n in waiting),'inbox-waiting-excludes-thread')
    check(any('Atlas' in n.name for n in waiting) and any('Ada' in n.name for n in waiting),'inbox-waiting-has-both')
def walk_chat():
    start=tree('20-chats')
    check(not any(n.name in ("Add to favorites","Mute") for n in start),'hidden-swipe-actions')
    try:target=find(start,'^eng($|,|[.])','Button')
    except AssertionError:
        if not IOS:raise
        check(False,'conversation-a11y')
        # The reference app exposes the invisible swipe action instead of its row.
        recent=find(start,'^Recent$','Button')
        target=Item('eng via its row centre','Button',0,recent.y+recent.h+144,402,72)
    target.tap()
    screen("21-conversation",'.*Message #?eng|.*Login 401|.*has been answering 401|.*3 replies')
    buttons=[n for n in tree('21-confirm') if n.kind=='Button']
    check(sum('See who is here' in n.name for n in buttons)==1,'single-members-action')
    for label in ['3 replies','See the whole request','Approve','Decline','More options']:
        check(sum(n.name==label for n in buttons)==1,'focus-'+label)
    decline=find(buttons,'^Decline$')
    more=find(buttons,'^More options$')
    check(abs(decline.y+decline.h/2-more.y-more.h/2)<=2,'menu-aligned',decline.y+decline.h/2,more.y+more.h/2)
    back('chat-back')
    wait('22-chats','^New$','Button')

def record(name):
    if not os.getenv('RECORD','1')=='1':return None
    args=['xcrun','simctl','io',DEVICE,'recordVideo','--codec=h264',str(OUT/(name+'.mp4'))] if IOS else ['adb','shell','screenrecord','--bit-rate','4000000','--time-limit','170','/sdcard/'+name+'.mp4']
    recorder=sp.Popen(args,stdout=open(OUT/(name+'.record'),'a'),stderr=sp.STDOUT)
    time.sleep(1.15)
    return recorder
def finish(recorder,name):
    if not recorder:return
    try:
        time.sleep(.62)
        if IOS:recorder.send_signal(signal.SIGINT)
        else:sh("pkill -INT -x screenrecord",check=False)
        recorder.wait(30)
        if not IOS:adb('pull','/sdcard/'+name+'.mp4',str(OUT/(name+'.mp4')))
        note('recorded',name,(OUT/(name+'.mp4')).stat().st_size)
    except Exception as err:
        recorder.terminate()
        note('recording error',str(err))
def entry(label,fn):
    global problems
    problems=[]
    recorder=record(label)
    try:fn()
    except Exception as err:
        problems.append(str(err)[:200])
        try:
            tree("failed-"+label)
            snap("failed-"+label)
        except Exception as capture:note('capture error',str(capture)[:200])
        traceback.print_exc()
    finally:finish(recorder,label)
    note('FAIL' if problems else 'PASS',label,*problems)
    return list(problems)


def walk_swipe():
    find(tree('23-initial'),'^You($|,)',"Button")
    snap('23-initial')
    if IOS:axe("swipe","--start-x","68","--start-y","534","--end-x","354","--end-y","534","--duration","0.65")
    else:sh("input swipe 126 1127 638 1127 460")
    screen('24-you', '^Settings($|,|[.])', 'Button')
    back('24a-back')
    screen('25-return', '^Recent')
    wait('25-return','^New$','Button')

def walk_pull():
    assert not IOS
    find(tree('34-initial'),'^You($|,)',"Button")
    snap('34-initial')
    sh('input swipe 135 1390 579 1390 760')
    screen('35-you', '^Settings($|,|[.])', 'Button')
    back('35a-back')
    screen('36-return', '^Recent')
    wait('36-return','^New$','Button')

def walk_workspace():
    assert not IOS
    section('Drive')
    screen('26-drive','^Documents$')
    start=tree('26-before')
    sh('input swipe 221 1150 221 415 520')
    time.sleep(1.8)
    items=tree('27-collapsed')
    snap('27-collapsed')
    avatar=find(items,'^You($|,)',"Button")
    toolbar(items,'^Make a new file')
    first=find(start,'^You($|,)',"Button")
    check(avatar.x==first.x and avatar.y==first.y,'avatar-stays-in-bar')
    check(any(x.name=='Drive' and x.y < avatar.y+avatar.h and x.x>=avatar.x+avatar.w for x in items),'drive-title-in-bar')
    x,y=round(avatar.x+avatar.w/2),round(avatar.y+avatar.h/2)
    sh(f"input swipe {x} {y} {x} {y} 710")
    screen('28-workspaces','^Workspaces$')
    wait('28-workspaces','^Add workspace')
    back('28-back')
    click('29-avatar','^You($|,)','Button')
    screen('29a-you','^Settings($|,|[.])','Button')
    back('29b-back')
    wait('29c-drive','^Make a new file','Button')

def walk_pin():
    start=tree('37-start')
    row=find(start,'^eng($|,|[.])','Button')
    snap('37-start')
    check(not any(n.name=='Favorites' for n in start),'no-favorites-at-start')
    y=round(row.y+row.h/2)
    if IOS:
        axe('swipe','--start-x','343','--start-y',str(y),'--end-x','192','--end-y',str(y),'--duration','0.58')
        screen('38-panes','^Add to favorites$')
        wait('38-panes','^Mute$')
        axe('swipe','--start-x','75','--start-y',str(y),'--end-x','326','--end-y',str(y),'--duration','0.55')
        time.sleep(1.3)
        back_at=tree('39-closed')
        find(back_at,'^Recent$')
        check(not any(n.name in ('Favorites','Mute','Add to favorites') for n in back_at),'reversal-only-closes-pane')
        snap('39-closed')
    else:
        sh(f'input swipe 600 {y} 234 {y} 600')
        screen('38-favorite','^Favorites')
        items=tree('39-added')
        recent=find(items,'^Recent')
        check(any(n.y<recent.y and re.match('^eng($|,|[.])',n.name,re.I) for n in items),'eng-pinned-above-recent')

def walk_backtrack():
    for i in range(2):
        click(f'40-chat-{i}','^eng($|,|[.])','Button')
        screen(f'41-thread-{i}','.*3 replies|.*Message #?eng')
        items=tree(f'41-front-{i}')
        check(not any(n.name in ('Recent','New','Favorites','My Home') for n in items),'chat-only')
        if i==0:click('41-top','^Navigate up','ImageButton')
        else:back('41-system')
        screen(f'42-list-{i}','^Recent')
        find(tree('42-list'),'^New$','Button')
    click('43-profile','^You($|,)',"Button")
    click('44-settings','^Settings($|,|[.])','Button')
    screen('45-settings','^AI and usage')
    back('45-back')
    screen('46-profile','^Settings($|,|[.])','Button')
    back('46-back')
    screen('47-root','^Recent')

def walk_account():
    click('50-home','^You($|,)','Button')
    click('51-you','^Edit$','Button')
    screen('52-account','^Change photo$')
    time.sleep(1)
    front=tree('52-account')
    change=find(front,'^Change photo$','Button')
    bar=find(front,'^OK$','Button')
    size=92 if IOS else 184
    check(change.y >= bar.y + bar.h + size,'photo-clears-bar',change,bar)
    find(front,'^Time zone$|^Time zone,')
    fields=[x for x in front if re.search('TextField|EditText',x.kind)]
    check(len(fields)>0,'account-name-editable')
    if fields:
        fields[0].tap()
        time.sleep(1)
        snap('53-name')
        keyboard('account-keyboard', True) if not IOS else find(tree('53-name'),'^Next$|^next$|^Return$|^return$|^space$')
    if not IOS:sh('input keyevent 4')
    click('54-account','^OK$','Button')
    screen('55-you','^Settings($|,|[.])','Button')

def open_setting(prefix, label):
    click(prefix+'-home','^You($|,)','Button')
    click(prefix+'-you','^Settings($|,|[.])','Button')
    wait(prefix+'-top','^AI and usage','Button')
    edge=(802 if IOS else 1520)
    for step in range(4):
        choices=tree(prefix+'-options-'+str(step))
        current=next((n for n in choices if n.kind=='Button' and re.match('^'+label+'($|,)',n.name,re.I)),None)
        if current and current.y>(118 if IOS else 275) and current.y+current.h<edge:
            snap(prefix+'-before')
            current.tap()
            return
        if IOS:axe('swipe','--start-x','205','--start-y','700','--end-x','205','--end-y','438','--duration','0.66')
        else:sh('input swipe 406 1290 406 828 680')
        time.sleep(1.3)
    raise AssertionError('Did not see '+label)

def split_tabs(prefix, labels):
    ui=tree(prefix)
    nodes=[find(ui,'^'+name+'($|,| )') for name in labels]
    for i,node in enumerate(nodes):
        if IOS:check(node.kind=='Button',prefix+'-selectable-'+labels[i])
        check(node.y>=(115 if IOS else 226) and node.y+node.h < (700 if IOS else 1300),prefix+'-visible-'+labels[i],node)
        if i:
            check(abs(node.y-nodes[0].y)<2 and abs(node.h-nodes[0].h)<2,prefix+'-aligned-'+labels[i])
            check(node.x + 1 >= nodes[i-1].x+nodes[i-1].w,prefix+'-distinct-'+labels[i])
    return nodes

def walk_vault():
    open_setting('60','Vault')
    screen('61-team','^Payments')
    slots=split_tabs('61-team',['Team','Personal','Connections'])
    slots[1].tap()
    screen('62-personal','^Billing details')
    another=split_tabs('62-personal',['Team','Personal','Connections'])
    check(abs(slots[1].x-another[1].x)<2 and abs(slots[1].w-another[1].w)<2,'vault-personal-position')
    another[2].tap()
    screen('63-connections','^1Password')
    split_tabs('63-connections',['Team','Personal','Connections'])[0].tap()
    screen('64-team','^Shop admin')
    back('64-return')
    wait('65-settings','^Vault','Button')
def walk_skills():
    open_setting('70','Skills')
    screen('71-team','^Weekly report')
    sides=split_tabs('71-team',['Team','Personal'])
    sides[1].tap()
    time.sleep(1.6)
    snap('72-personal')
    switched=split_tabs('72-personal',['Team','Personal'])
    check(not any(n.name.startswith("Weekly report") for n in tree("72-personal")),"personal-hides-team-skills")
    switched[0].tap()
    screen('73-team','^Weekly report')
    back('73-return')
    wait('74-settings','^Skills','Button')
def walk_connectors():
    open_setting('80','Connectors')
    screen('81-team','^Helpdesk')
    tabs=split_tabs('81-team',['Team','Personal'])
    search=wait('81-field','.*','TextField|EditText|SearchField')
    check(search.y>=tabs[0].y+tabs[0].h-2,'connectors-field-clear-of-tabs',tabs[0],search)
    tabs[1].tap()
    time.sleep(1.7)
    snap('82-personal')
    split_tabs('82-personal',['Team','Personal'])[0].tap()
    screen('83-return','^Helpdesk')
    click('84-search','.*','TextField|EditText|SearchField')
    time.sleep(1.3)
    text('zzqfern')
    screen('85-none','.*[Nn]o (results|service|connector)|.*[Nn]othing|.*[Cc]onnect by address')
    tap=wait('86-clear','^Clear search|^Clear text|^Clear$','')
    tap.tap()
    screen('87-helpdesk','^Helpdesk')

SCENARIOS=[('profile',walk_profile),('usage',walk_usage),('new',walk_new),('recipient',walk_recipient),('search',walk_search),('missing',walk_missing),('drive',walk_drive),('agents',walk_agents),('inbox',walk_inbox),('chat',walk_chat)]
SCENARIOS.extend([('swipe',walk_swipe),('pin',walk_pin),('account',walk_account)])
if not IOS:SCENARIOS.extend([('pull',walk_pull),('workspace',walk_workspace),('backtrack',walk_backtrack)])
SCENARIOS.append(('drivequery',walk_drivequery))
SCENARIOS.extend([('vault',walk_vault),('skills',walk_skills),('connectors',walk_connectors)])
def install(version):
    path=os.environ.get(('BEFORE_' if version=='before' else '')+('APP' if IOS else 'APK'))
    if not path:return
    if IOS:
        sim('terminate',PKG,check=False)
        sim('uninstall',PKG,check=False)
        sim('install',path,timeout=240)
    else:
        adb('uninstall',PKG,check=False)
        adb('install','-r','-g',path,timeout=240)
def main():
    global OUT
    root=OUT
    if not IOS:
        sh("settings put system show_touches 1")
        sh("settings put secure show_ime_with_hard_keyboard 1")
        sh("settings put global hide_error_dialogs 1")
    compare=bool(os.environ.get('BEFORE_APP' if IOS else 'BEFORE_APK'))
    if IOS:
        start_axe()
        note("ping",str(axe("ping"))[:180])
    root.mkdir(exist_ok=True); report={}
    for version in (['before','after'] if compare else ['after']):
        OUT=root/version
        OUT.mkdir(exist_ok=True)
        note("starting",version)
        if compare:install(version)
        if not IOS:
            sh("wm size 720x1520")
            sh("wm density 320")
            sh("cmd overlay enable --user current com.android.internal.systemui.navbar.threebutton",check=False)
            time.sleep(5)
            adb("logcat","-c")
        report[version]={}
        for name,fn in SCENARIOS:
            only=os.getenv('SCENARIOS','')
            if only and name not in only.split(','):continue
            for attempt in range(3):
                try:
                    launch('work' if name in ('vault','connectors') else 'team')
                    wait('restart','^Recent')
                    break
                except Exception as err:
                    note("retry launch",str(err)[:180])
                    if attempt==2:raise
                    if IOS:sim("bootstatus","-b",timeout=360,check=False)
            report[version][name]=entry(name,fn)
            (root/'report.json').write_text(json.dumps(report,indent=2))
        if not IOS:
            log=adb("logcat","-d","-v","raw","-s","ReactNativeJS:I","AndroidRuntime:E")
            (OUT/'device.log').write_text(log)
    if not IOS:
        for i in range(14):
            sh("am force-stop",PKG)
            sh("am start -W -a android.intent.action.VIEW -d 'agenteschat:///chat/00000000-0000-4000-8000-0000000000c2?pictures=team/phone-chat-conversation--channel-with-messages'",PKG)
            key="cold"+str(i)
            report['after'][key]=[]
            try:
                screen(key,"^Message #eng")
                items=tree(key)
                controls=[find(items,'^'+t+'$','Button') for t in ['Approve','Decline','More options']]
                composer=find(items,'^Message #eng','EditText')
                find(items,'^Navigate up','ImageButton')
                note(key,'approval bottom',max(n.y+n.h for n in controls),'composer',composer.y)
                assert max(n.y+n.h for n in controls)<composer.y
            except Exception as e:report['after'][key].append('cold geometry '+str(e)[:175])
            if report["after"][key]:
                time.sleep(3)
                snap(key+"-late")
                items=tree(key+"-late")
                note(key,"late",[(n.name,n.y+n.h) for n in items if n.name in ["Approve","More options"]])
            (OUT/(key+".log")).write_text("\n".join(x for x in adb('logcat','-d','-v','raw','-s','ReactNativeJS:I').splitlines() if 'trace-layout' in x))
            adb("logcat","-c")
            (root/'report.json').write_text(json.dumps(report,indent=2))
    if IOS:broker.stdin.close()
    if any(report['after'].values()):sys.exit(1)

if __name__=="__main__":
    main()
