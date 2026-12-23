#!/usr/bin/env bash
# Pictures for PR #3296 on the Android emulator: the made-up workspace's widget that lacks a permission, and what
# "Allow" asks, in the light and the dark theme.
set -uo pipefail
apk="$1"
out="$2"
pkg="$3"
mkdir -p "$out"
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
sleep 25
adb shell settings put global hide_error_dialogs 1 || true
adb install -r -g "$apk" > "$out/install.txt" 2>&1 || { cat "$out/install.txt"; exit 1; }
shot() { adb exec-out screencap -p > "$out/$1.png"; }
# The middle of the first element whose text or label is exactly $1, or nothing.
middle() {
  adb shell uiautomator dump /sdcard/ui.xml > /dev/null 2>&1
  adb exec-out cat /sdcard/ui.xml > "$out/ui.xml" 2> /dev/null
  python3 - "$1" "$out/ui.xml" << 'PY'
import re, sys
for node in re.findall(r"<node [^>]*>", open(sys.argv[2], errors="replace").read()):
    said = re.findall(r'(?:text|content-desc)="([^"]*)"', node)
    if any(s.lower() == sys.argv[1].lower() for s in said):
        a, b, c, d = map(int, re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', node).groups())
        print((a + c) // 2, (b + d) // 2)
        break
PY
}
for look in light dark; do
  if [ "$look" = dark ]; then adb shell cmd uimode night yes; else adb shell cmd uimode night no; fi
  sleep 2
  at=""
  for try in 1 2 3; do
    adb shell am force-stop "$pkg"
    adb logcat -c
    adb shell "am start -W -a android.intent.action.VIEW -d 'agenteschat://widget/widget-lacking' $pkg" > /dev/null
    for _ in $(seq 15); do sleep 3; at=$(middle Allow); [ -n "$at" ] && break; done
    [ -n "$at" ] && break
    shot "$look-try$try"
  done
  adb logcat -d -v brief '*:W' ReactNativeJS:V > "$out/$look-log.txt" 2>&1 || true
  [ -z "$at" ] && continue
  sleep 2
  shot "$look-card"
  # shellcheck disable=SC2086
  adb shell input tap $at
  sleep 3
  shot "$look-dialog"
  cp "$out/ui.xml" "$out/$look-ui.xml"
done
ls -la "$out"
