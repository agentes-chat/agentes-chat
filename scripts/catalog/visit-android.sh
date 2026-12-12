#!/usr/bin/env bash
set -euo pipefail
mkdir -p results
if [ "$MODE" = routes ]; then
  bun scripts/catalog/phone.ts --apk "$APK" --out results --shard "$PART/$TOTAL"
else
  adb install -r -g "$APK"
  python3 scripts/catalog/visit.py
fi
