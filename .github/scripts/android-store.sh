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
row 'the app asks for no full screen' "$(adb shell dumpsys package "$pkg" | grep -c USE_FULL_SCREEN_INTENT || true)" -eq 0
# Once from its page, so it is signed in and its words are kept.
open "link?org=$north&to=/"
sleep 20
key 3

# The whole of a ring, the app closed and the phone in use; the first with pictures, then as today's server rings.
for way in alone today; do
  anew
  way_of=start; [ "$way" = today ] && way_of=today
  push_ring "$way_of"
  sleep 3; shot "store-$way-04"; sleep 6; shot "store-$way-10"; sleep 6; shot "store-$way-16"
  note "$way: $(owner)"; records >> "$said"
  shade; shot "store-$way-shade"; adb shell cmd statusbar collapse
  sleep 25; anew
  push_ring "$way_of"
  timeline "$way"
  note "$way: last heard at $last s, Answer last on screen by itself at $banner s"
  if [ "$way" = alone ]; then
    row 'one push: samples from 5 to 43 s without its sound' "$silent" -eq 0
    row 'one push: still heard at 41 s' "$last" -ge 41
    row 'one push: silent by 49 s' "$last" -le 48
    row 'one push: its notification gone at the end' "$(ring_up)" -eq 0
  fi
done

# Its process killed as soon as it rings.
anew
push_ring start
sleep 5
adb shell "kill -9 \$(pidof $pkg)"
sleep 1
row 'killed: no process' "$(adb shell pidof "$pkg" | wc -w | tr -d ' ')" -eq 0
timeline killed quick
row 'killed: samples from 5 to 43 s without its sound' "$silent" -eq 0
row 'killed: still heard at 42 s' "$last" -ge 42
row 'killed: silent by 49 s' "$last" -le 48
row 'killed: its notification gone at the end' "$(ring_up)" -eq 0

# In Doze, on battery, the screen off, and its process killed.
anew
adb shell am kill "$pkg"
adb shell dumpsys battery unplug
key 223
sleep 3
adb shell dumpsys deviceidle force-idle deep >> "$said" 2>&1
push_ring start
sleep 5
adb shell "kill -9 \$(pidof $pkg)"
note "in Doze: deep $(adb shell dumpsys deviceidle get deep), $(adb shell dumpsys power | grep -m1 -o 'mWakefulness=[A-Za-z]*')"
timeline doze quick
row 'in Doze to the end' "$(adb shell dumpsys deviceidle get deep | grep -c IDLE)" -eq 1
row 'in Doze, killed: samples from 5 to 43 s without its sound' "$silent" -eq 0
row 'in Doze, killed: still heard at 42 s' "$last" -ge 42
row 'in Doze, killed: silent by 49 s' "$last" -le 48
row 'in Doze, killed: its notification gone at the end' "$(ring_up)" -eq 0
adb shell dumpsys deviceidle unforce > /dev/null
adb shell dumpsys battery reset
key 224; adb shell wm dismiss-keyguard; sleep 2

# Answered elsewhere, and missed.
for end in over miss; do
  anew
  push_ring start
  sleep 6
  row "$end: it rang" "$(ringing)" -ge 1
  push_ring "$end"
  sleep 4
  row "$end: silent" "$(ringing)" -eq 0
  row "$end: its notification gone" "$(ring_up)" -eq 0
  shade; shot "store-$end"; adb shell cmd statusbar collapse
done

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
    push_ring start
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
        row 'then the home screen, 140 s: beats' "$(beats_in 140)" -ge 12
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
    push_ring start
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
push_ring start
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
