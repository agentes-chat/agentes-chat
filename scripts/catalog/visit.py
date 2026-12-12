import subprocess as sp, os, json, time, pathlib, re, sys
from pathlib import Path
root = Path("results")
device = os.environ["DEVICE"]
bundle = os.environ["BUNDLE"]
mode = os.environ["MODE"]
def run(*cmd, ok=True, wait=60):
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
    sim("io","screenshot","--type=png",str(dest)+".png",ok=False,wait=65)
def detail(dest):
    result=run("axe","describe-ui","--udid",device,ok=False,wait=25)
    Path(str(dest)+".json").write_text(result)
def save(entry):
    with open(root/'visits.jsonl','a') as log:
        log.write(json.dumps(entry)+'\n')
    print(entry['id'],entry['theme'],entry.get('path'),entry.get('errors'),entry.get('firstError'),entry.get('elapsed'))
targets = json.loads((Path(os.environ["RUNNER_TEMP"])/"targets.json").read_text())
sample = ['phone-chat-chats--','phone-chat-conversation--general','phone-agents-agents--','phone-shell-you--','phone-files-drive--','phone-settings-settings--','phone-work-inbox--','phone-shell-search--','phone-chat-new-channel--','phone-files-wiki--loaded','phone-onboarding-sign-in--','phone-agents-agent-profile--atlas','phone-agents-new-agent--dev']
if mode == 'sample':
    targets=[row for row in targets if any(row['id'].startswith(s) for s in sample)][:18]
def visit(targets,looks):
    stale=0
    for theme in looks:
        sim("ui","appearance",theme)
        world=None
        depth=0
        folder = root / theme
        folder.mkdir(exist_ok=True)
        for row in targets:
            start=time.time()
            key=row["id"]
            path=row['path'].split('?')[0]
            section=path in ['/drive','/agents','/activity']
            fresh=world!=row['world'] or row.get('sheet') or row.get('cold') or depth>=15 or section
            if fresh:
                sim("terminate",bundle,ok=False)
                if world!=row['world']:
                    sim("uninstall",bundle,ok=False)
                    sim("install",os.environ['APP'])
                sim("launch",bundle,"-pictureWorld",row['world'])
                docs=Path(sim("get_app_container",bundle,"data"))/"Library/Caches"
                depth=0
            docs.mkdir(exist_ok=True,parents=True)
            ask=docs/'next-screen.txt'
            ans=docs/'visit.json'
            if ask.exists():
                ask.unlink()
            if ans.exists():
                ans.unlink()
            now=docs/'next.txt'
            now.write_text(row['link'])
            now.replace(ask)
            until=time.time()+(45 if fresh else 24)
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
                result.update(errors=1,firstError='Wrong destination: '+str(result.get('path')))
            time.sleep(.85)
            dest=folder/key
            capture(dest)
            if (mode=='sample' or (theme=='light' and any(key.startswith(s) for s in sample))):
                detail(dest)
            save(dict(result,id=key,theme=theme,elapsed=round(time.time()-start,2)))
            depth+=1
            stale=0 if 'url' in result else stale+1
            world=None if result.get('errors') or row.get('sheet') or section else row['world']
            if stale>=3:
                raise Exception('The app did not answer')
    sim("terminate",bundle,ok=False)
visit(targets, ['light','dark'] if mode=='routes' else ['light'])
