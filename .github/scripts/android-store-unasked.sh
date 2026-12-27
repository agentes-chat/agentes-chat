# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Android says nothing at all to an Answer: the app's own look at the phone has to do.
open "link?org=$north&to=/"
sleep 20
key 3
adb shell "touch /data/data/$pkg/files/ring-unasked; chmod 666 /data/data/$pkg/files/ring-unasked"
answer_cmd() { echo "cmd activity start-activity -n $pkg/chat.agentes.pushfaces.RingActivity -a chat.agentes.pushfaces.ANSWER -d ring:$ring_id --es title 'Ada is calling you' --es message '' --es channelId calls --es sound default --es tag $ring_id --es subtitle Northwind --es sender '$sender' --es body '$body,\"endsAt\":\"$ends\"}'"; }
for after in 0.5 1 2 3 never; do
  adb shell cmd statusbar collapse; adb shell am force-stop "$pkg"
  key 223; sleep 3; key 224; sleep 3
  log_anew
  push_ring start
  sleep 7
  if [ "$after" = never ]; then adb shell "$(answer_cmd)" > /dev/null 2>&1; else adb shell "$(answer_cmd); sleep $after; cmd window dismiss-keyguard" > /dev/null 2>&1; fi
  sleep 20
  shot "unasked-$after"
  if [ "$after" = never ]; then
    row 'the phone stays locked: never joined' "$(lines open | wc -l | tr -d ' ')" -eq 0
    row 'the phone stays locked: it rings on' "$(ringing)" -eq 1
  else
    row "unlocked $after s after Answer, Android silent: joined" "$(lines open | wc -l | tr -d ' ')" -eq 1
  fi
done
