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
  [ "$on" = 1 ] || shot "race-$tries"
}
adb shell settings put global animator_duration_scale 5
adb shell settings put global transition_animation_scale 5
for gap in 0 0.05 0.1 0.15 0.2 0.25 0.3 0.4 0.5 0.7 0.9; do
  try "the lock screen goes, Answer $gap s later" "$gap"
done
# With the ring's page there already, and its asking 4 s after.
adb shell "touch $late; chmod 666 $late"
for gap in 2.6 2.9 3.2 3.4 3.6 3.7 3.8 3.9 4; do
  try "Answer, the lock screen goes $gap s later, asked at 4 s" "late $gap"
done
row 'walked' "$tries" -ge 1
note "told nothing in $hits of $tries, joined in $hit_joined of those"
row 'Answer as the lock screen goes: joined each time' "$joined" -eq "$tries"
row 'the case came up' "$hits" -ge 1
adb shell rm -f "$late"
adb shell settings put global animator_duration_scale 1
adb shell settings put global transition_animation_scale 1

# The ring's body on the locked phone, pressed twice as Android 14 wants it.
anew
locked_now
push_ring start
sleep 5
key 224; sleep 2
shot body-twice-1
adb shell 'input tap 400 700; sleep 0.3; input tap 400 700'
sleep 3
shot body-twice-2
note "words: $(words | grep -oE '(text|content-desc)="[^"]+"' | sort -u | tr '\n' ' ' | cut -c1-400)"
pin 4
sleep 12
shot body-twice-3
state 'its body pressed twice and the PIN typed'
row 'body pressed twice: the app in front after the PIN' "$(top | grep "$pkg/" | grep -vc LockedCall)" -eq 1
unlocked
