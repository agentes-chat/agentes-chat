# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Answer as the lock screen is going already, with the page out of sight, and the ring's body pressed on a locked phone.
late="/data/data/$pkg/files/ring-late"
open "link?org=$north&to=/"
sleep 20
key 3
# What the notification's Answer starts, once Android has let it through.
answer_cmd() { echo "am start -n $pkg/chat.agentes.pushfaces.RingActivity -a chat.agentes.pushfaces.ANSWER -d ring:$ring_id --es title 'Ada is calling you' --es message '' --es channelId calls --es sound default --es tag $ring_id --es subtitle Northwind --es sender '$sender' --es body '$body,\"endsAt\":\"$ends\"}'"; }
gone_already() { adb logcat -d | grep -c "Ignoring dismiss because we're already going away" || true; }
tries=0; hits=0; hit_joined=0; joined=0
adb shell settings put global animator_duration_scale 5
adb shell settings put global transition_animation_scale 5
for gap in 0 0.1 0.2 0.3 0.4 0.5 0.6 0.8 1 1.3 1.6 2; do
  adb shell cmd statusbar collapse
  adb shell am force-stop "$pkg"
  key 223; sleep 3; key 224; sleep 3
  log_anew
  push_ring start
  sleep 5
  tries=$((tries + 1))
  adb shell "wm dismiss-keyguard & sleep $gap; $(answer_cmd)" >> "$out/store-push.txt" 2>&1
  sleep 20
  hit=$(gone_already); on=$(lines open | wc -l | tr -d ' ')
  [ "$hit" = 0 ] || { hits=$((hits + 1)); hit_joined=$((hit_joined + on)); }
  joined=$((joined + on))
  note "gap $gap: Android said nothing $hit, joined $on, ring still up $(ring_up), top $(top | grep -oE '[a-z.A-Z]+/[.a-zA-Z]+' | head -1)"
  shot "unlock-$gap"
done
adb shell settings put global animator_duration_scale 1
adb shell settings put global transition_animation_scale 1
note "the lock screen going already in $hits of $tries, joined in $hit_joined of those"
row 'Answer as the lock screen goes: joined each time' "$joined" -eq "$tries"

# The page out of sight as Android is asked, the phone still locked.
adb shell "touch $late; chmod 666 $late"
for away in home covered; do
  adb shell am force-stop "$pkg"
  log_anew
  locked_now
  push_ring start
  sleep 5
  key 224; sleep 1
  adb shell "$(answer_cmd)" >> "$out/store-push.txt" 2>&1
  sleep 1
  if [ "$away" = home ]; then key 3; else adb shell am start -a android.media.action.STILL_IMAGE_CAMERA_SECURE > /dev/null 2>&1; fi
  sleep 14
  shot "late-$away"
  state "asked with its page out of sight ($away)"
  row "$away, locked still: never joined" "$(lines open | wc -l | tr -d ' ')" -eq 0
  row "$away, locked still: it rings on" "$(ring_up)" -eq 1
  row "$away, locked still: the app itself not started" "$(adb shell dumpsys activity activities | grep -c "Hist .*$pkg/.MainActivity" || true)" -eq 0
  unlocked
done
adb shell rm -f "$late"

# The ring's body pressed on the locked phone, by where it is.
for where in closed behind; do
  anew
  [ "$where" = behind ] && { open "link?org=$acme&to=/"; sleep 15; log_anew; }
  locked_now
  push_ring start
  sleep 5
  key 224; sleep 2
  shot "body-$where-1"
  for n in 1 2 3; do
    at=''
    for w in 'Ada[^"]*' 'Incoming call'; do at=$(at_words "$w"); [ -z "$at" ] || break; done
    note "look $n: \"$w\" at ${at:-nowhere}, words: $(words | grep -oE '(text|content-desc)="[^"]+"' | sort -u | tr '\n' ' ' | cut -c1-400)"
    [ -n "$at" ] || break
    # shellcheck disable=SC2086
    set -- $at
    adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2))
    sleep 3
    shot "body-$where-tap-$n"
    adb shell dumpsys window | grep -qE 'mCurrentFocus.*Bouncer' && break
    [ "$(words | grep -ciE 'enter pin|keyguard_pin|pinEntry' || true)" = 0 ] || break
  done
  pin 4
  shot "body-$where-pin"
  sleep 12
  shot "body-$where-after"
  state "$where, its body pressed and the PIN typed"
  row "$where, body: the app in front after the PIN" "$(top | grep "$pkg/" | grep -vc LockedCall)" -eq 1
  unlocked
done
anew
row 'no crash' "$(grep -c 'FATAL EXCEPTION' "$out/calls-log.txt" || true)" -eq 0
