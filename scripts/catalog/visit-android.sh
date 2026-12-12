#!/usr/bin/env bash
set -euo pipefail
mkdir -p results
adb shell settings put global hide_error_dialogs 1
adb shell settings put secure anr_show_background 0
adb shell 'dumpsys window | grep -m1 mCurrentFocus' || true
if [ "$MODE" = routes ]; then
  bun scripts/catalog/phone.ts --apk "$APK" --out results --shard "$PART/$TOTAL"
else
  adb install -r -g "$APK"
  if [ "$SCENARIOS" = isolate ]; then
    python3 -u scripts/catalog/drive.py
  elif [ "$SCENARIOS" = timing ]; then
    python3 -u scripts/catalog/android-tour.py
  elif [ "$MODE" = measure ]; then
    python3 -u scripts/catalog/measure.py
  elif [ "$MODE" = size ] || [ "$MODE" = sample ]; then
    bun scripts/catalog/visit-list.ts > "$RUNNER_TEMP/targets.json"
    python3 -u scripts/catalog/size.py
  else
    python3 -u scripts/catalog/gestures.py
  fi
fi
