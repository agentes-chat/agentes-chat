# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Answer and Decline on the ring's notification, unlocked and locked, sent once or again and again (`store-doors-today`).
way=start; [ "${3#store-doors}" = -today ] && way=today
num() { python3 -c 'import sys
h = 0
for c in sys.argv[1]: h = (31 * h + ord(c)) & 0xFFFFFFFF
h |= 1
print(h - (1 << 32) if h >= 1 << 31 else h)' "$1"; }
ringing() { adb shell dumpsys notification | grep -E 'mSoundNotificationKey' | grep -cE "$ring_id|\|$(num "$ring_id")\|" || true; }
if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -lt 31 ]; then
  adb reboot; adb wait-for-device; until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
  adb root > /dev/null 2>&1; adb wait-for-device; sleep 30; key 82; adb shell wm dismiss-keyguard
fi
adb shell cmd audio set-ringer-mode NORMAL > /dev/null 2>&1 || true
open "link?org=$north&to=/"
sleep 20
key 3
# Answered and declined with the phone in use: the app closed, behind, and in front on another workspace.
for where in closed behind front; do
  for choice in Answer Decline; do
    anew
    if [ "$where" != closed ]; then
      open "link?org=$acme&to=/"
      sleep 15
      [ "$where" = behind ] && { key 3; sleep 4; }
      log_anew
    fi
    push_ring $way
    sleep 4
    shot "store-$where-$choice-1"
    state "$where, rings"
    choose "$choice" "$where-$choice"
    sleep 3
    shot "store-$where-$choice-2"
    row "$where, $choice: silent 3 s later" "$(ringing)" -eq 0
    sleep 17
    shot "store-$where-$choice-3"
    state "$where, $choice"
    if [ "$choice" = Answer ]; then
      row "$where, answered: joined once" "$(lines open | wc -l | tr -d ' ')" -eq 1
      row "$where, answered: in its own workspace alone" "$(lines astray | wc -l | tr -d ' ')" -eq 0
      row "$where, answered: the ongoing notification" "$(service)" -ge 1
      row "$where, answered: the app in front" "$(top | grep -c "$pkg/")" -eq 1
      key 3
      if [ "$where" = closed ]; then
        row 'then the home screen, 40 s: beats' "$(beats_in 40)" -ge 3
        shade; shot store-ongoing
        was=$(reads)
        press body; sleep 6; shot store-ongoing-pressed
        row 'its notification pressed: the call' "$(reads)" -gt "$was"
        row 'and joined once still' "$(lines open | wc -l | tr -d ' ')" -eq 1
        key 3; sleep 2; shade
        press mute; sleep 3; shot store-muted
        row 'muted there' "$(lines mic | tail -1 | grep -c off)" -eq 1
        shade; press hangup; sleep 5
        row 'hung up there: no notification' "$(service)" -eq 0
        row 'hung up there: the server told' "$(lines leave | wc -l | tr -d ' ')" -eq 1
      fi
    else
      row "$where, declined: the server told once" "$(lines decline | wc -l | tr -d ' ')" -eq 1
      row "$where, declined: never in the call" "$(lines open | wc -l | tr -d ' ')" -eq 0
      [ "$where" = front ] || row "$where, declined: nothing opened" "$(top | grep -c "$pkg/")" -eq 0
    fi
  done
done

# With a PIN and the screen off: the app closed and behind.
for where in closed behind; do
  for choice in Answer Decline body; do
    anew
    if [ "$where" = behind ]; then
      open "link?org=$acme&to=/"
      sleep 15
      log_anew
    fi
    locked_now
    push_ring $way
    sleep 6
    state "locked, $where, rings, nobody touched it"
    shot "store-locked-$where-$choice-1"
    key 224
    sleep 2
    shot "store-locked-$where-$choice-2"
    row "locked, $where, $choice: it rings" "$(ringing)" -ge 1
    if [ "$choice" = body ]; then
      tap_words Ada || note 'no name to press'
      sleep 1
      tap_words Ada
    else
      choose "$choice" "locked-$where-$choice" locked
    fi
    sleep 3
    shot "store-locked-$where-$choice-3"
    state "locked, $where, $choice pressed"
    if [ "$choice" = Decline ]; then
      row "locked, $where, declined: silent" "$(ringing)" -eq 0
      sleep 20
      row "locked, $where, declined: the server told once" "$(lines decline | wc -l | tr -d ' ')" -eq 1
      row "locked, $where, declined: still locked" "$(adb shell dumpsys window policy | grep -m1 -c 'showing=true')" -eq 1
      row "locked, $where, declined: nothing of the app over the lock" "$(top | grep -c "$pkg/")" -eq 0
    else
      note "words on screen: $(words | grep -oE '(text|content-desc)="[^"]+"' | sort -u | tr '\n' ' ' | cut -c1-500)"
      pin 3
      shot "store-locked-$where-$choice-4"
      sleep 15
      shot "store-locked-$where-$choice-5"
      state "locked, $where, $choice and the PIN typed"
      row "locked, $where, $choice: the app in front after the PIN" "$(top | grep "$pkg/" | grep -vc LockedCall)" -eq 1
      if [ "$choice" = Answer ]; then
        row "locked, $where, answered: joined once" "$(lines open | wc -l | tr -d ' ')" -eq 1
        row "locked, $where, answered: silent" "$(ringing)" -eq 0
        row "locked, $where, answered: in its own workspace alone" "$(lines astray | wc -l | tr -d ' ')" -eq 0
        key 3
        row "locked, $where, answered: the home screen, 30 s: beats" "$(beats_in 30)" -ge 2
      fi
    fi
    unlocked
  done
done
# The phone locked with its app's notifications hidden there: what shows, and that it rings.
adb shell settings put secure lock_screen_allow_private_notifications 0
anew
locked_now
push_ring $way
sleep 6
key 224
sleep 2
shot store-locked-private
row 'locked, what is sensitive hidden: it rings' "$(ringing)" -ge 1
adb shell settings put secure lock_screen_allow_private_notifications 1
unlocked
anew
log_anew
adb logcat -b crash -d > "$out/store-crash.txt" 2>&1 || true
row 'no crash of the app in all of it' "$(cat "$out/store-crash.txt" "$out/calls-log.txt" | grep -cE "Process: $pkg|FATAL EXCEPTION|Fatal signal" || true)" -eq 0
