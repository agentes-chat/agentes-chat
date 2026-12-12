import subprocess as sp, os, json, time, pathlib, re, sys
from pathlib import Path
root = Path("results")
device = os.environ["DEVICE"]
bundle = os.environ["BUNDLE"]
mode = os.environ["MODE"]
def run(*cmd, ok=True, wait=210):
    try:
        result = sp.run(cmd, text=True, capture_output=True, timeout=wait)
        if ok and result.returncode:
            print(result.stderr[:500])
            result.check_returncode()
        return result.stdout.strip()
    except sp.TimeoutExpired:
        if ok:
            raise
        print("timeout",cmd[:4])
        return ""
def sim(command, *args, **kwargs):
    return run("xcrun","simctl",command,device,*args,**kwargs)
def capture(dest):
    for trial in range(3):
        sim("io","screenshot","--type=png",str(dest)+".png",ok=False,wait=45)
        out=Path(str(dest)+".png")
        if out.exists() and out.stat().st_size>5000:break
        out.unlink(missing_ok=True)
        time.sleep(1)
def detail(dest):
    result=run("axe","describe-ui","--udid",device,ok=False,wait=25)
    Path(str(dest)+".json").write_text(result)
def save(entry):
    with open(root/'visits.jsonl','a') as log:
        log.write(json.dumps(entry)+'\n')
    print(entry['id'],entry['theme'],entry.get('path'),entry.get('errors'),entry.get('firstError'),entry.get('elapsed'))
targets = json.loads((Path(os.environ["RUNNER_TEMP"])/"targets.json").read_text())
sample = ['phone-chat-chats--','phone-chat-conversation--general','phone-agents-agents--','phone-shell-you--','phone-files-drive--','phone-settings-settings--','phone-work-inbox--','phone-shell-search--','phone-chat-new-channel--','phone-files-wiki--loaded','phone-onboarding-sign-in--','phone-agents-agent-profile--atlas','phone-agents-new-agent--dev']
if mode=="size":
    keep=json.loads(Path("scripts/catalog/samples.json").read_text())
    targets=[row for row in targets if row['id'] in keep]
    sim('ui','content_size','accessibility-extra-extra-extra-large')
    print("Content size",sim('ui','content_size',ok=False))
if mode == 'sample':
    samples=set(Path('scripts/catalog/specific.txt').read_text().split())
    targets=[row for row in targets if row['id'] in samples]
def visit(targets,looks):
    stale=0
    budget=time.time()+141*60
    for theme in looks:
        sim("ui","appearance",theme)
        world=None
        depth=0
        folder = root / theme
        folder.mkdir(exist_ok=True)
        queue=list(targets)
        retried=set()
        for row in queue:
            if time.time()>budget:
                print('Saving completed screens')
                return
            start=time.time()
            key=row["id"]
            path=row['path'].split('?')[0]
            section=path in ['/drive','/agents','/activity']
            fresh=os.getenv('SCENARIOS')=='cold' or world!=row['world'] or row.get('sheet') or row.get('cold') or depth>=22 or section
            dest=folder/key
            try:
                if fresh:
                    sim("terminate",bundle,ok=False,wait=24)
                    if world!=row['world']:
                        sim("uninstall",bundle,ok=False,wait=95)
                        for attempt in range(3):
                            try:
                                sim("install",os.environ['APP'],wait=280)
                                break
                            except Exception:
                                if attempt==2:raise
                                sim("bootstatus","-b",ok=False,wait=195)
                                time.sleep(2)
                        docs=Path(sim("get_app_container",bundle,"data"))/"Library/Caches"
                        docs.mkdir(exist_ok=True,parents=True)
                    for f in ['next-screen.txt','visit.json']:
                        (docs/f).unlink(missing_ok=True)
                    sim("launch",bundle,"-pictureWorld",row['world'])
                    depth=0
                ask=docs/'next-screen.txt'
                ans=docs/'visit.json'
                now=docs/'next.txt'
                now.write_text(row['link'])
                now.replace(ask)
                until=time.time()+(65 if fresh else 26)
                result={'errors':1, 'firstError':'timeout'}
                while time.time()<until:
                    time.sleep(.18)
                    if ans.exists():
                        try:
                            tmp=json.loads(ans.read_text())
                        except (ValueError,OSError): continue
                        if tmp.get('url')==row['link']:
                            result=tmp
                            break
                if result.get('path') not in (path, '/section'+path):
                    result.update(errors=1,firstError=result.get('firstError') or 'Wrong destination: '+str(result.get('path')))
                time.sleep(2.8 if key.startswith("phone-onboarding-") else .9)
                capture(root/(theme+key+'-early'))
                time.sleep(4)
                capture(root/(theme+key+'-later'))
                time.sleep(8)
                capture(dest)
                f=docs/'permission-steps.json'
                if f.exists():(root/(theme+key+'.json')).write_bytes(f.read_bytes())
                detail(dest)
                if not Path(str(dest)+'.png').exists():
                    result.update(errors=1,firstError='No screenshot')
                errorfile = docs.parent.parent/'Documents/preview-error.txt'
                if errorfile.exists():
                    Path(str(dest)+'.err').write_bytes(errorfile.read_bytes())
                    errorfile.unlink()
                if (docs/'intl.json').exists():
                    (root/'intl.json').write_bytes((docs/'intl.json').read_bytes())
                if result.get('errors') or (mode=='size'  and key in ['phone-chat-chats--team-workspace','phone-files-drive--loaded','phone-work-search--start','phone-agents-agents--loaded']):
                    detail(dest)
                    if result.get('errors') and Path(str(dest)+'.json').exists():
                        run("axe","tap","--label","Details","--udid",device,ok=False,wait=55)
                        time.sleep(1)
                        capture(str(dest)+'-details')
                        detail(str(dest)+'-details')
                depth+=1
            except Exception as err:
                result={'errors':1,'firstError':str(err)[:220]}
            # Keep the first result in the trace. Give a Simulator transport failure one fresh install
            # after the rest of the theme. Application errors stay visible and never count as a pass.
            network=result.get("firstError","") or ""
            noCapture=not Path(str(dest)+'.png').exists()
            attempt=2 if key in retried else 1
            save(dict(result,id=key,theme=theme,elapsed=round(time.time()-start,2),attempt=attempt))
            if attempt==1 and (noCapture or ("simctl" in network and 'Wrong destination' not in network)):
                queue.append(row)
                retried.add(key)
            stale=0 if 'url' in result else stale+1
            world=None if result.get('errors') else row['world']
            if row.get('sheet') or section: depth=23
            if stale>=3:
                print('Rebooting device')
                sim('shutdown',ok=False)
                sim('boot',ok=False)
                sim('bootstatus','-b',wait=310)
                sim('ui','appearance',theme)
                stale=0
    sim("terminate",bundle,ok=False)
visit(targets, ['light','dark'] if mode in ('routes','sample') else ['light'])
