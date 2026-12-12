from pathlib import Path
def patch(file,a,b):
 p=Path(file)
 s=p.read_text()
 assert s.count(a)==1,(file,a)
 p.write_text(s.replace(a,b))
p='src/lib/perf-watch.ts'
# Exercise the actual transition. No open chat or preparatory steps, keeping the timing instrumentation.
patch(p,'const steps = tourSteps(isDocked()).map(','''const steps = tourSteps(isDocked()).filter(s=>s.name==="tab.drive"||s.name==="tab.activity"||s.name==="tab.chats").map(''')
patch(p,'step.go();','''console.log("[drive] start "+step.name+" "+performance.now());
  step.go();
  console.log("[drive] issued "+step.name+" "+performance.now());''')
patch(p,'watchMs: WATCH_MS[step.go]','watchMs: step.name==="tab.drive"?2600:1200')
patch('pictures/world.ts','const shot = shotOf(Linking.getLinkingURL());','''const initial = Linking.getLinkingURL()||"";
  globalThis.__variant=initial.split("variant=")[1]||"full";
  console.log("[drive] trial",globalThis.__variant);
  const shot = shotOf(initial);''')
patch('pictures/world.ts','if (interactive || tour === DM_ADA_ID) timingDm(state);','timingDm(state);')
p='src/features/drive/DriveScreen.tsx'
patch(p,'  const when = useWhen();','''  const when = useWhen();
  const variant=globalThis.__variant;
  console.log('[drive] body '+performance.now());''')
patch(p,'  const content = (','''  console.log("[drive] draw "+performance.now()+" "+view+" "+visible);
  const content = (''')
patch(p,'toolbarSearch || bare ? null : (','variant==="search" || toolbarSearch || bare ? null : (')
patch(p,'{bare ? null : (','{variant==="chips" || bare ? null : (')
patch(p,'<FolderRows folders={subfolders}', '<FolderRows folders={variant==="folders"?[]:subfolders}')
patch(p,'{sections.map((s) => (','{variant!=="grid" && sections.map((s) => (')
patch(p,'actions={add ? [add] : header.actions}','actions={variant==="menu"?header.actions:(add ? [add] : header.actions)}')
patch(p,'{content}\n    </LargeTitleScreen>', '{variant==="body"?null:content}\n    </LargeTitleScreen>')
patch('src/ui/IconTile.tsx','{ditherPaths(color, cells).map((p) => (','{globalThis.__variant!=="tiles" && ditherPaths(color, cells).map((p) => (')
