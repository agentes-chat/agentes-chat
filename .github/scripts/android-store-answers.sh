# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Answer on the locked phone, then the PIN, the app behind: again and again.
joined=0; front=0; page=0; crashed=0; pressed=0
for i in $(seq 10); do
  anew
  open "link?org=$acme&to=/"
  sleep 12
  log_anew
  locked_now
  push_ring start
  sleep 4
  key 224
  sleep 1
  shade
  tap_words Answer || { tap_words Expand; sleep 1; tap_words Answer; } && pressed=$((pressed + 1))
  sleep 3
  pin 10
  joined=$((joined + $(lines open | wc -l)))
  front=$((front + $(top | grep "$pkg/" | grep -vc LockedCall)))
  page=$((page + $(adb logcat -d -s ReactNativeJS:V | grep -c 'Running "LockedCall"')))
  crashed=$((crashed + $(adb logcat -d | grep -c 'FATAL EXCEPTION')))
  shot "answers-$i"
  unlocked
done
note "Answer pressed $pressed of 10: joined $joined, the app in front $front, the page of a locked call drawn $page, crashes $crashed"
row 'no crash' "$crashed" -eq 0
row 'each joined once' "$joined" -eq "$pressed"
