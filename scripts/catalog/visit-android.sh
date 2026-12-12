#!/usr/bin/env bash
set -euo pipefail
mkdir -p results
if [ "$MODE" = routes ]; then
  bun scripts/catalog/phone.ts --apk "$APK" --out results --shard "$PART/$TOTAL"
else
  adb install -r -g "$APK"
  if [ "$MODE" = measure ]; then
    python3 -u scripts/catalog/measure.py
  elif [ "$MODE" = size ] || [ "$MODE" = sample ]; then
    bun scripts/catalog/visit-list.ts > "$RUNNER_TEMP/targets.json"
    python3 -u scripts/catalog/size.py
  else
    python3 -u scripts/catalog/gestures.py
  fi
fi
