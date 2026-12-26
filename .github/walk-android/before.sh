#!/usr/bin/env bash
# before.sh <sha>: the phone's own code of that commit in the tree, on its own libraries and today's sample worlds.
set -euo pipefail
git fetch --quiet --depth 1 origin "$1"
rm -rf apps/mobile/app apps/mobile/src
git archive "$1" apps/mobile/app apps/mobile/src apps/mobile/package.json patches bun.lock package.json | tar -x
bun install --frozen-lockfile
git checkout --quiet HEAD -- apps/mobile/src/lib/pictures.ts apps/mobile/app/_layout.tsx
git status --short | wc -l
