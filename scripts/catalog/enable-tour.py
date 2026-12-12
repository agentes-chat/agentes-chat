# Android lacks the iOS launch defaults API. For both release bundles of this opt-in timing run,
# set the same conversation on the existing watcher. Don't change any of its steps or sampling.
from pathlib import Path
import os
if os.getenv('SCENARIOS') not in ('timing','isolate'): quit()
p=Path('src/lib/perf-watch.ts')
s=p.read_text()
assert s.count('if (PERF_BENCH && Platform.OS === "ios")')==1 and s.count('conversation = Settings.get("perfTour")')==1
p.write_text(s.replace('if (PERF_BENCH && Platform.OS === "ios")','if (PERF_BENCH && Platform.OS === "android")').replace('conversation = Settings.get("perfTour")','conversation = "dm-00000000-0000-4000-8000-0000000000a1"'))
if os.getenv('SCENARIOS')=='isolate':
    exec(Path('../../scripts/catalog/isolate.py').read_text())
