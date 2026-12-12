#!/usr/bin/env bash
set -euo pipefail
mkdir -p results
if [ "$MODE" = routes ]; then
  bun scripts/catalog/phone.ts --apk "$APK" --out results --shard "$PART/$TOTAL"
else
  adb install -r -g "$APK"
  if [ "$MODE" = measure ]; then python3 -u scripts/catalog/measure.py; else python3 -u scripts/catalog/visit.py; fi
fi
