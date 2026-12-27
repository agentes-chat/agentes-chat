# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# A ring sent once, and another notification with a sound while it rings: another app's, and a message of our own.
adb shell cmd audio set-ringer-mode NORMAL > /dev/null 2>&1 || true
open "link?org=$north&to=/"
sleep 20
key 3
for who in other own; do
  anew; adb logcat -b events -c; sleep 70
  push_ring start
  mine=$ring_id
  sleep 14
  row "$who: rings at 14 s" "$(ringing)" -ge 1
  if [ "$who" = other ]; then
    adb shell cmd notification post -t Hello other 'Another app'
  else
    ring_id=$(cat /proc/sys/kernel/random/uuid)
    fcm 'Ada' default "{\"orgId\":\"$north\",\"kind\":\"mention\",\"notificationId\":\"$ring_id\",\"channelId\":\"$launch\"}"
    ring_id=$mine
  fi
  when=''
  while now=$(($(date +%s) - began)); [ "$now" -lt 42 ]; do when="$when $now:$(ringing)"; sleep 1; done
  note "$who: the ring's own sound after:$when"
  adb logcat -b events -d | grep notification_alert | sed -E 's/.*notification_alert: //' | sed "s/$mine/RING/; s/^/      /"
  adb logcat -d -s RingProbe:W | grep tick | sed -E 's/.*(tick)/\1/' | awk '{n=$2; $2=""; if ($0 != was) {print "      app sees, from tick " n ":" $0; was=$0}}'
  adb shell cmd notification cancel other > /dev/null 2>&1 || true
done
