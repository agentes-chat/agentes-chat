# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# What Android does with a ring by what the app posted just before, asked of the ring's own id.
adb shell cmd audio set-ringer-mode NORMAL > /dev/null 2>&1 || true
flag="/data/data/$pkg/files/ring-again"
open "link?org=$north&to=/"
sleep 20
key 3
events() {
  adb logcat -b events -d | grep -E "notification_alert" | grep "$pkg" | sed -E 's/^([0-9-]+ [0-9:.]+).*notification_alert: /\1 /' | sed "s/$ring_id/RING/" | sed "s/^/      alert /"
  adb logcat -d -s RingProbe:W | grep tick | sed -E 's/.*(tick)/\1/' | awk '{n=$2; $2=""; if ($0 != was) {print "      app sees, from tick " n ":" $0; was=$0}}'
}
message() { ring_id=$(cat /proc/sys/kernel/random/uuid); fcm 'Ada' default "{\"orgId\":\"$north\",\"kind\":\"mention\",\"notificationId\":\"$ring_id\",\"channelId\":\"$launch\"}"; }
looks() {
  heard=0; seen=0; when=''
  while now=$(($(date +%s) - began)); [ "$now" -lt "$1" ]; do
    seen=$((seen + 1)); if [ "$(ringing)" = 0 ]; then when="$when $now:-"; else heard=$((heard + 1)); when="$when $now:on"; fi
    sleep 1
  done
  note "$2: the ring's own sound in $heard of $seen looks:$when"
}
anew_quiet() { anew; adb logcat -b events -c; sleep 70; }
for round in calm one four; do
  for way in start today again; do
    [ "$round $way" = 'calm again' ] && continue
    anew_quiet
    adb shell rm -f "$flag"
    [ "$way" = again ] && adb shell "touch $flag; chmod 666 $flag"
    [ "$round" = one ] && { message; sleep 20; }
    [ "$round" = four ] && for _ in 1 2 3 4; do message; sleep 3; done
    way_of=start; [ "$way" = today ] && way_of=today
    push_ring "$way_of"
    sleep 5
    adb shell dumpsys audio | grep -iE 'state:started' | cut -c1-260 | sed 's/^/      player /'
    adb shell dumpsys media.audio_flinger | grep -E '^ +[0-9]+ +(yes|no) .*' | head -8 | cut -c1-200 | sed 's/^/      track /'
    shot "cool-$round-$way"
    looks 42 "$round, $way"
    events
  done
done
# A volume key, with the ring sent once and with it posted again.
for way in start again; do
  anew_quiet
  adb shell rm -f "$flag"
  [ "$way" = again ] && adb shell "touch $flag; chmod 666 $flag"
  push_ring start
  sleep 7
  note "before the volume key: $(ringing)"
  key 25
  looks 40 "a volume key at 7 s, $way"
  events
done
adb shell rm -f "$flag"
anew
row 'walked' 1 -eq 1
