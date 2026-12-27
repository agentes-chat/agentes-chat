# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Answer as a PIN has just been typed and the lock screen goes, at more and more after it. Then, in a build that has
# `ring-unasked`, with Android never asked to dismiss the lock screen: the app's own look at the phone has to do.
open "link?org=$north&to=/"
sleep 20
key 3
flag="/data/data/$pkg/files/ring-unasked"
answer_cmd() { echo "cmd activity start-activity -n $pkg/chat.agentes.pushfaces.RingActivity -a chat.agentes.pushfaces.ANSWER -d ring:$ring_id --es title 'Ada is calling you' --es message '' --es channelId calls --es sound default --es tag $ring_id --es subtitle Northwind --es sender '$sender' --es body '$body,\"endsAt\":\"$ends\"}'"; }
showing() { adb shell dumpsys window policy | grep -m1 -oE 'showing=[a-z]+'; }
typed="cmd window dismiss-keyguard; sleep 1.5; cmd input text 1234; cmd input keyevent 66"
start_locked() {
  adb shell am force-stop "$pkg"
  adb shell locksettings set-pin 1234 > /dev/null 2>&1
  key 223; sleep 4; key 224; sleep 2
  log_anew
  push_ring start
  sleep 5
  was=$(showing)
}
hits=0; hit_joined=0; asked=0; tries=0; joined=0; locked=0
try() {
  start_locked
  tries=$((tries + 1)); [ "$was" = showing=true ] && locked=$((locked + 1))
  adb shell "$typed; sleep $1; $(answer_cmd)" >> "$out/store-push.txt" 2>&1
  for _ in $(seq 25); do [ "$(lines open | wc -l)" -ge 1 ] && break; sleep 1; done
  on=$(lines open | wc -l | tr -d ' ')
  hit=$(adb logcat -d | grep -c "Ignoring dismiss because we're already going away" || true)
  ask=$(adb logcat -d | grep -c 'requesting to dismiss Keyguard' || true)
  [ "$hit" = 0 ] || { hits=$((hits + 1)); hit_joined=$((hit_joined + on)); }
  [ "$ask" = 0 ] || asked=$((asked + 1))
  joined=$((joined + on))
  note "$2 $1 s after the PIN: before $was, Android asked $ask, said nothing $hit, joined $on, ringing $(ringing), top $(top | grep -oE '[a-z.A-Z]+/[.a-zA-Z]+' | head -1)"
  adb logcat -d -v time | grep -E "Ignoring dismiss|requesting to dismiss|START u0.*(RingActivity|AppIcon|MainActivity|LAUNCHER)|mHideAnimationFinished|Displayed" | cut -c7-190 | sed 's/^/        /' | head -9
  [ "$on" = 1 ] || { shot "pin-$tries"; adb shell "debuggerd -j \$(pidof $pkg)" 2>&1 | sed -n '/^"main"/,/^$/p' | head -30; }
  unlocked
}
if [ "${UNASKED:-}" = '' ]; then
  for gap in 0 0.03 0.06 0.09 0.12 0.15 0.18 0.21 0.24 0.27 0.3 0.35 0.4 0.5; do try "$gap" 'Answer'; done
  adb shell settings put global animator_duration_scale 5
  adb shell settings put global transition_animation_scale 5
  for gap in 0 0.1 0.2 0.3 0.4 0.5 0.7 0.9; do try "$gap" 'slow, Answer'; done
  adb shell settings put global animator_duration_scale 1
  adb shell settings put global transition_animation_scale 1
  note "$tries tries, locked before $locked, Android asked in $asked, said nothing in $hits, joined in $hit_joined of those"
  row 'locked before each' "$locked" -eq "$tries"
  row 'joined each time' "$joined" -eq "$tries"
fi
adb shell "touch $flag; chmod 666 $flag"
for after in typed never; do
  start_locked
  row "never asked, $after: locked before" "$(showing | grep -c true)" -eq 1
  if [ "$after" = typed ]; then adb shell "$(answer_cmd); sleep 0.5; $typed" > /dev/null 2>&1; else adb shell "$(answer_cmd)" > /dev/null 2>&1; fi
  sleep 20
  shot "unasked-$after"
  if [ "$after" = typed ]; then
    row 'never asked, the PIN typed: joined' "$(lines open | wc -l | tr -d ' ')" -eq 1
  else
    row 'never asked, still locked: never joined' "$(lines open | wc -l | tr -d ' ')" -eq 0
    row 'never asked, still locked: it rings on' "$(ringing)" -eq 1
  fi
  unlocked
done
