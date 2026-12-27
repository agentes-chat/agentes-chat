# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Answer pressed while the lock screen is going already: from Android 16 it is told nothing.
late="/data/data/$pkg/files/ring-late"
open "link?org=$north&to=/"
sleep 20
key 3
answer_cmd() { echo "cmd activity start-activity -n $pkg/chat.agentes.pushfaces.RingActivity -a chat.agentes.pushfaces.ANSWER -d ring:$ring_id --es title 'Ada is calling you' --es message '' --es channelId calls --es sound default --es tag $ring_id --es subtitle Northwind --es sender '$sender' --es body '$body,\"endsAt\":\"$ends\"}'"; }
said_nothing() { adb logcat -d | grep -c "Ignoring dismiss because we're already going away" || true; }
command_of() {
  case "$1" in
    ahead*) echo "$(answer_cmd); sleep ${1#ahead }; cmd window dismiss-keyguard" ;;
    late*) echo "$(answer_cmd); sleep ${1#late }; cmd window dismiss-keyguard" ;;
    *) echo "cmd window dismiss-keyguard; sleep $1; $(answer_cmd)" ;;
  esac
}
hits=0; hit_joined=0; tries=0; joined=0
try() {
  adb shell cmd statusbar collapse
  adb shell am force-stop "$pkg"
  key 223; sleep 3; key 224; sleep 3
  log_anew
  push_ring start
  sleep 5
  tries=$((tries + 1))
  adb shell "$(command_of "$2")" >> "$out/store-push.txt" 2>&1
  for _ in $(seq 30); do [ "$(lines open | wc -l)" -ge 1 ] && break; sleep 1; done
  hit=$(said_nothing); on=$(lines open | wc -l | tr -d ' ')
  [ "$hit" = 0 ] || { hits=$((hits + 1)); hit_joined=$((hit_joined + on)); }
  joined=$((joined + on))
  note "$1: Android said nothing $hit, joined $on, top $(top | grep -oE '[a-z.A-Z]+/[.a-zA-Z]+' | head -1), ringing $(ringing)"
  adb logcat -d -v time | grep -E "Ignoring dismiss|requesting to dismiss|keyguardGoingAway|[Kk]eyguardDone|exitKeyguardAndFinish|onKeyguardExitFinished|START u0.*(RingActivity|MainActivity|AppIcon)|RingProbe" | cut -c1-150 | grep -v tick | sed 's/^/        /' | head -8
  [ "$on" = 1 ] || {
    shot "race-$tries"
    adb shell "debuggerd -j \$(pidof $pkg)" > "$out/stack-$tries.txt" 2>&1
    adb shell "debuggerd -b \$(pidof $pkg)" > "$out/native-$tries.txt" 2>&1
    sed -n '/^"main"/,/^$/p' "$out/stack-$tries.txt" | head -40
  }
}
# The asking falls between the lock screen's order to go and its going.
for gap in 0 0.04 0.08 0.12 0.16 0.2 0.24 0.28 0.32 0.36 0.4 0.44 0.48 0.52 0.56 0.6 0.7 0.8; do
  try "Answer, the lock screen goes $gap s later" "ahead $gap"
done
adb shell "touch $late; chmod 666 $late"
adb shell settings put global animator_duration_scale 5
adb shell settings put global transition_animation_scale 5
for n in $(seq 16); do
  try "Answer, the lock screen goes 2.9 s later, asked at 4 s, $n" "late 2.9"
done
row 'walked' "$tries" -ge 1
note "told nothing in $hits of $tries, joined in $hit_joined of those"
row 'Answer as the lock screen goes: joined each time' "$joined" -eq "$tries"
row 'the case came up' "$hits" -ge 1
adb shell rm -f "$late"
adb shell settings put global animator_duration_scale 1
adb shell settings put global transition_animation_scale 1

