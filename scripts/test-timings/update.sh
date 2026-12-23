#!/usr/bin/env bash
# Brings the times CI splits the backend tests by (backend.json) up to date from one of its runs: a merge queue run
# that passed, which tests every file. Needs gh.
# Usage: scripts/test-timings/update.sh <run id>
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
gh run download "$1" --pattern 'test-timings-backend-*' --dir "$dir"
jq -s '{version: .[0].version, files: (map(.files) | add | to_entries | sort_by(.key) | from_entries)}' \
  "$dir"/*/timings.json > "$dir/backend.json"
mv "$dir/backend.json" "$(dirname "$0")/backend.json"
