# shellcheck shell=bash disable=SC2154
# A call that rings an app that asks for no full screen, sourced by android-calls.sh. Ends as its rows say.
call="north_${launch}_ada_rings"
tl="$out/store-timeline.txt"
sender="{\"id\":\"$ada\",\"kind\":\"agent\",\"name\":\"Ada\"}"
again=''
# A push as Firebase hands it to the app (Google Play services' own broadcast, which the app's Firebase library takes),
# with what packages/adapters/src/push-fcm.ts sends, and the few seconds Android lets an urgent one start something.
fcm() {
  adb shell cmd deviceidle tempwhitelist -d 10000 "$pkg" > /dev/null
  adb shell "am broadcast -f 0x10000020 -a com.google.android.c2dm.intent.RECEIVE -n $pkg/com.google.firebase.iid.FirebaseInstanceIdReceiver --es google.message_id $RANDOM$RANDOM$RANDOM --es google.delivered_priority high --es google.original_priority high --es title '$1' --es message '' --es channelId $2 --es sound default --es tag $ring_id --es subtitle Northwind --es sender '$sender' --es body '$3'" >> "$out/store-push.txt" 2>&1
}
# push_ring start | today (as a server rings an app too old to ring by itself) | over | miss
push_ring() {
  case "$1" in
    start | today)
      ring_id=$(cat /proc/sys/kernel/random/uuid)
      ends=$(date -u -d "@$(($(adb shell date +%s | tr -d '\r') + 45))" +%Y-%m-%dT%H:%M:%S.000Z)
      began=$(date +%s)
      body="{\"orgId\":\"$north\",\"kind\":\"call_incoming\",\"notificationId\":\"$ring_id\",\"callId\":\"$call\""
      if [ "$1" = start ]; then
        fcm 'Ada is calling you' calls "$body,\"endsAt\":\"$ends\"}"
      else
        (for _ in 1 2 3 4 5 6 7 8 9; do fcm 'Ada is calling you' calls "$body}"; sleep 4; done) &
        again=$!
      fi
      ;;
    over) fcm '' default "{\"orgId\":\"$north\",\"kind\":\"call_ring_over\",\"ringId\":\"$ring_id\",\"callId\":\"$call\",\"reason\":\"answered\"}" ;;
    miss) fcm 'Missed call from Ada' default "{\"orgId\":\"$north\",\"kind\":\"call_missed\",\"notificationId\":\"$(cat /proc/sys/kernel/random/uuid)\",\"line\":\"$ring_id\",\"callId\":\"$call\"}" ;;
  esac
}
# What rings now: Android's own player on the ringtone, and whose notification Android says it plays and vibrates for.
players() { adb shell dumpsys audio | grep -E 'AudioPlaybackConfiguration.*state:started' | grep -c 'USAGE_NOTIFICATION_RINGTONE' || true; }
owner() { adb shell dumpsys notification | grep -E 'm(Sound|Vibrate)NotificationKey' | tr -s ' \n' ' ' | cut -c1-260; }
ringing() { adb shell dumpsys notification | grep -E 'mSoundNotificationKey' | grep -c "$pkg" || true; }
ring_up() { adb shell dumpsys notification --noredact | grep -E "NotificationRecord\(.*pkg=$pkg" | grep -c 'channel=calls' || true; }
records() { adb shell dumpsys notification --noredact | grep -E "^ *NotificationRecord\(.*pkg=$pkg" | cut -c1-260; }
words() {
  adb shell "rm -f /sdcard/w.xml; timeout 15 uiautomator dump /sdcard/w.xml" > /dev/null 2>&1
  adb exec-out cat /sdcard/w.xml 2> /dev/null | tr '>' '\n'
}
says() { words | grep -cE "(text|content-desc)=\"$1\"" || true; }
note() { echo "      $*" | tee -a "$said"; }
state() {
  note "$1: top $(top | grep -oE '[a-z.A-Z]+/[.a-zA-Z]+' | head -1), $(adb shell dumpsys power | grep -m1 -o 'mWakefulness=[A-Za-z]*'), locked $(adb shell dumpsys window policy | grep -m1 -oE 'showing=[a-z]+'), sound players $(players), ring notification $(ring_up)"
  note "$(owner)"
}
at_words() {
  words | grep -E "(text|content-desc)=\"$1\"" | head -1 | sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/'
}
tap_words() {
  # shellcheck disable=SC2046
  set -- "$1" $(at_words "$1")
  [ $# = 5 ] || return 1
  adb shell input tap $((($2 + $4) / 2)) $((($3 + $5) / 2))
}
# Presses a button of the ring's notification: on the banner, else in the shade, opened where it is folded.
choose() {
  if tap_words "$1"; then note "$1 pressed where it showed"; return; fi
  shot "store-$2-unseen"
  shade
  if tap_words "$1"; then note "$1 pressed in the shade"; return; fi
  shot "store-$2-folded"
  tap_words Expand && sleep 1
  if tap_words "$1"; then note "$1 pressed once its notification was opened"; return; fi
  words | grep -oE '(text|content-desc)="[^"]+"' | sort -u | head -60 >> "$said"
  note "no \"$1\" to press"
}
pin() {
  adb shell input text 1234
  key 66
  sleep "${1:-8}"
}
locked_now() {
  adb shell locksettings set-pin 1234 > /dev/null 2>&1
  key 223
  sleep 3
}
# Every few seconds until the ring's time is past: does it sound, and is the button to answer on the screen by itself?
timeline() {
  echo "== $1" >> "$tl"
  silent=0; last=0; banner=0
  while now=$(($(date +%s) - began)); [ "$now" -lt 56 ]; do
    on=$(ringing); p=$(players); up=$(ring_up)
    b=-
    [ "${2:-}" = quick ] || b=$(says Answer)
    echo "$now s: sounds for us $on, players $p, notification $up, Answer on screen $b" >> "$tl"
    if [ "$now" -ge 5 ] && [ "$now" -le 43 ] && [ "$on" = 0 ]; then silent=$((silent + 1)); fi
    [ "$on" = 0 ] || last=$now
    [ "$b" = - ] || [ "$b" = 0 ] || banner=$now
    sleep 1
  done
}
anew() {
  [ -z "$again" ] || { kill "$again" 2> /dev/null; wait "$again" 2> /dev/null; again=''; }
  adb shell cmd statusbar collapse
  adb shell am force-stop "$pkg"
  log_anew
}

adb shell cmd audio set-ringer-mode NORMAL > /dev/null 2>&1 || true
ev="$out/diag-events.txt"
events() { echo "== $1" >> "$ev"; adb logcat -b events -d | grep -E "notification_(alert|enqueue|cancel)" | grep "$pkg" | cut -c1-330 >> "$ev"; adb logcat -b events -c; }
open "link?org=$north&to=/"
sleep 20
key 3
sleep 130
flight() { adb shell cmd connectivity airplane-mode enable; sleep 3; adb shell cmd connectivity airplane-mode disable; sleep 5; }
adb logcat -b events -c
for round in calm flight; do
  for way in today start; do
    [ "$round" = flight ] && flight
    adb shell am force-stop "$pkg"
    push_ring "$way"
    sleep 3; shot "diag-$round-$way-03"; row "$round, $way: heard at 3 s" "$(ringing)" -ge 1
    sleep 5; shot "diag-$round-$way-08"; row "$round, $way: heard at 8 s" "$(ringing)" -ge 1
    sleep 6; shot "diag-$round-$way-15"
    anew
    events "$round $way"
    sleep 5
  done
done
sleep 120
for org in $north $acme; do
  for way in today start; do
    anew
    open "link?org=$org&to=/"
    sleep 20
    adb logcat -b events -c
    push_ring "$way"
    for i in 1 2 3 4 5 6; do sleep 1; note "front, $way, $i: sound $(ringing), notification $(ring_up), $(adb shell dumpsys activity services "$pkg" | grep -c 'ServiceRecord.*RingService') ring service"; done
    shot "diag-front-$([ "$org" = "$north" ] && echo same || echo other)-$way"
    adb logcat -d -v time ReactNativeJS:V '*:W' | tail -60 > "$out/diag-front-$way-$org.txt"
    key 3; sleep 3
    note "front, $way, then away: sound $(ringing), notification $(ring_up)"
    shot "diag-front-$([ "$org" = "$north" ] && echo same || echo other)-$way-away"
    events "front $org $way"
  done
done
