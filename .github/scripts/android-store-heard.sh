# shellcheck shell=bash disable=SC2154
. "$(dirname "$0")/android-store-lib.sh"
# Is a ring really heard, second by second? Each case several times, sent once (`start`) and again and again (`today`).
cases="${3#store-heard}"; cases="${cases#-}"; tries="${TRIES:-3}"
sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
ringer() {
  adb shell cmd audio set-ringer-mode "$1" 2>&1 | grep -qi 'unknown\|no shell\|error' || true
  if [ "$sdk" -lt 35 ]; then
    case "$1" in NORMAL) v=5 ;; *) v=0 ;; esac
    adb shell media volume --stream 2 --set $v > /dev/null 2>&1; adb shell cmd media_session volume --stream 2 --set $v > /dev/null 2>&1
    [ "$1" != SILENT ] || adb shell settings put global mode_ringer 0
  fi
  note "ringer: $(adb shell dumpsys audio | grep -m1 -A3 'Ringer mode' | tr -s ' \n' ' ' | cut -c1-120)"
}
num() { python3 -c 'import sys
h = 0
for c in sys.argv[1]: h = (31 * h + ord(c)) & 0xFFFFFFFF
h |= 1
print(h - (1 << 32) if h >= 1 << 31 else h)' "$1"; }
message() {
  keep=$ring_id; ring_id=$(cat /proc/sys/kernel/random/uuid)
  fcm 'Ada' default "{\"orgId\":\"$north\",\"kind\":\"mention\",\"notificationId\":\"$ring_id\",\"channelId\":\"$launch\"}"
  ring_id=$keep
}
ring_id=none
[ "$cases" != twolate ] || tries=8
send() { # start | today, every 5 s as the server does
  adb logcat -b events -c
  if [ "$1" = start ]; then push_ring start; else
    ring_id=$(cat /proc/sys/kernel/random/uuid); began=$(date +%s)
    body="{\"orgId\":\"$north\",\"kind\":\"call_incoming\",\"notificationId\":\"$ring_id\",\"callId\":\"$call\""
    (for n in 0 1 2 3 4 5 6 7 8; do
      while [ $(($(date +%s) - began)) -lt $((n * 5)) ]; do sleep 0.3; done
      fcm 'Ada is calling you' calls "$body}"
    done) &
    again=$!
  fi
  number=$(num "$ring_id")
}
stop_sending() { [ -z "$again" ] || { kill "$again" 2> /dev/null; wait "$again" 2> /dev/null; again=''; }; }
# One look: s = its sound plays, v = it vibrates, u = its notification is up.
look() {
  d=$(adb shell "dumpsys notification; echo PLAYERS; dumpsys audio | grep 'state:started'")
  mine="$ring_id|\|$number\|"
  s=0; v=0; u=0
  if echo "$d" | grep mSoundNotificationKey | grep -qE "$mine" && echo "$d" | sed -n '/^PLAYERS/,$p' | grep -q USAGE_NOTIFICATION; then s=1; fi
  if echo "$d" | grep mVibrateNotificationKey | grep -qE "$mine"; then v=1; fi
  if echo "$d" | grep -E 'NotificationRecord\(' | grep 'channel=calls' | grep -qE "$ring_id| id=$number "; then u=1; fi
  now=$(($(date +%s) - began))
}
# watch <until>: what was heard from 2 s on; `at <second> <command>` lines of $plan are done on their time.
watch() {
  seen=0; heard=0; buzzed=0; lost=''; first=''; upto=0
  while look; [ "$now" -lt "$1" ]; do
    if [ "$now" -ge 2 ] && [ "$now" -le "${2:-43}" ]; then
      seen=$((seen + 1)); heard=$((heard + s)); buzzed=$((buzzed + v)); [ $s = 1 ] || lost="$lost $now"
    fi
    [ $s = 0 ] || first=${first:-$now}
    [ $u = 0 ] || upto=$now
    next=$(echo "$plan" | head -1)
    if [ -n "$next" ] && [ "$now" -ge "${next%% *}" ]; then plan=$(echo "$plan" | tail -n +2); eval "${next#* }"; fi
    sleep 0.4
  done
}
alerts() {
  adb logcat -b events -d | grep notification_alert | grep -E "$ring_id|\|$number\|" | sed -E 's/^[0-9-]+ ([0-9:.]+).*notification_alert: .*uid|.*notification_alert: //' |
    sed -E "s/^[0-9-]+ ([0-9:.]+).*null\|[0-9]+,/\1 /" | sed -E 's/\[[^,]*,/[/' | tr '\n' ' ' | cut -c1-300
}
mode_of() { adb shell dumpsys audio | grep 'state:started' | grep -o 'usage=[A-Z_]*' | tr '\n' ' '; }
say() { note "$1 | sounds $heard of $seen | vibrates $buzzed of $seen | silent at:${lost:- never} | first $first s | up till $upto s | end: sounds $s up $u | alerts $(alerts)"; }
trail() { # everything Android wrote of the app's notifications and services since the last ring was sent
  adb logcat -b events -d | grep -E "notification_(enqueue|alert|cancel|cancel_all|canceled)|am_(proc|kill|crash|fg|foreground|stop|destroy|create)[a-z_]*" | grep "$pkg" | cut -c1-330 | sed 's/^/        /' | tail -40 | tee -a "$said"
  adb logcat -d -v time | grep -iE "NotificationService|RingService|ActivityManager|GroupHelper" | grep -iE "ring|notif|foreground|chat.agentes" | cut -c1-260 | tail -20 | tee -a "$said"
}
fresh() { stop_sending; anew; sleep "${1:-5}"; }
finish() { stop_sending; adb logcat -b crash -d | grep -E "Process: $pkg|FATAL" | head -3 | tee -a "$said"; adb logcat -b crash -c; }
sweep() {
  t=$(adb shell dumpsys activity recents | grep -E 'Recent #' | grep "$pkg" | grep -oE '#[0-9]+ ' | sed -n 2p | tr -d '# ')
  [ -n "$t" ] || t=$(adb shell dumpsys activity recents | grep -E "taskId=[0-9]+" | grep -oE 'taskId=[0-9]+' | head -1 | cut -d= -f2)
  adb shell am stack remove "$t" 2>&1 | head -1
  note "swept task $t: left $(adb shell dumpsys activity recents | grep -E 'Recent #' | grep -c "$pkg")"
}
# On its first start an emulator up to Android 12L makes no notification sound at all.
if [ "$sdk" -lt 33 ]; then
  adb reboot; adb wait-for-device; until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
  adb root > /dev/null 2>&1; adb wait-for-device; sleep 30; key 82; adb shell wm dismiss-keyguard; adb shell logcat -G 8M
fi
ringer NORMAL
open "link?org=$north&to=/"
sleep 20
key 3
whole() { # case way n: its whole time heard
  watch 50
  say "$1 $2 #$3"
  row "$1 $2 #$3: looks without its sound" $((seen - heard)) -le "${4:-1}"
  row "$1 $2 #$3: silent and gone at 50 s" $((s + u)) -eq 0
  finish
}
for c in ${cases//+/ }; do
  for way in start today; do
    for n in $(seq "$tries"); do
      plan=''
      case "$c" in
        calm) fresh 70; send $way; sleep 1; whole calm $way "$n" ;;
        one) fresh 70; message; sleep 20; send $way; whole one $way "$n" ;;
        four) fresh 70; for _ in 1 2 3 4; do message; sleep 3; done; send $way; whole four $way "$n" ;;
        burst) fresh 70; for _ in 1 2 3 4; do message; done; send $way; whole burst $way "$n" 3 ;;
        during)
          fresh 70
          plan='10 message
14 message
18 adb shell cmd notification post -t Hello other$RANDOM Another > /dev/null
26 message
27 message
33 adb shell cmd notification post -t Hello other$RANDOM Another > /dev/null'
          send $way; whole during $way "$n" ;;
        killed)
          fresh; plan="5 adb shell \"kill -9 \\\$(pidof $pkg)\""
          send $way; whole killed $way "$n" 6 ;;
        swept)
          fresh; open "link?org=$acme&to=/"; sleep 12; key 3; sleep 3
          plan="5 adb shell am kill $pkg; adb shell am kill-all
9 sweep"
          send $way; whole swept $way "$n"; note "process: $(adb shell pidof "$pkg")" ;;
        doze)
          fresh; adb shell am kill "$pkg"; adb shell dumpsys battery unplug; key 223; sleep 3
          adb shell dumpsys deviceidle force-idle deep > /dev/null 2>&1
          plan="5 adb shell \"kill -9 \\\$(pidof $pkg)\""
          send $way; whole doze $way "$n" 6
          adb shell dumpsys deviceidle unforce > /dev/null; adb shell dumpsys battery reset; key 224; adb shell wm dismiss-keyguard ;;
        dozing)
          fresh; adb shell am kill "$pkg"; adb shell dumpsys battery unplug; key 223; sleep 3
          adb shell dumpsys deviceidle force-idle deep > /dev/null 2>&1
          send $way; whole dozing $way "$n"
          adb shell dumpsys deviceidle unforce > /dev/null; adb shell dumpsys battery reset; key 224; adb shell wm dismiss-keyguard ;;
        flight)
          fresh 70; adb shell cmd connectivity airplane-mode enable; sleep 3; adb shell cmd connectivity airplane-mode disable; sleep 5
          message; sleep 3
          send $way; sleep 2; shot "heard-flight-$way-$n"; whole flight $way "$n" 2 ;;
        key)
          ringer NORMAL; fresh; plan='8 key 25'
          send $way; watch 45 7; before=$((seen - heard))
          lost=''; say "key $way #$n (to 7 s)"
          row "key $way #$n: heard before" "$before" -le 1
          # Looked at again with the key pressed from the start of the look.
          ringer NORMAL; fresh; send $way; while look; [ "$now" -lt 8 ]; do sleep 0.3; done; key 25; sleep 2
          seen=0; heard=0; buzzed=0
          while look; [ "$now" -lt 44 ]; do seen=$((seen + 1)); heard=$((heard + s)); buzzed=$((buzzed + v)); sleep 0.5; done
          say "key $way #$n (after)"
          row "key $way #$n: sounds or buzzes after it" $((heard + buzzed)) -eq 0
          finish ;;
        over | miss)
          fresh; send $way; while look; [ "$now" -lt 9 ]; do sleep 0.3; done
          row "$c $way #$n: heard before" $s -eq 1
          stop_sending; [ "$c $way" = 'over today' ] || push_ring "$c"
          t=0; while look; [ $((s + u)) != 0 ] && [ $t -lt 25 ]; do t=$((t + 1)); sleep 0.6; done
          note "$c $way #$n: silent and gone $((now - 9)) s after"
          if [ $((s + u)) != 0 ]; then
            note "left: s $s u $u"
            echo "$d" | grep -E 'm(Sound|Vibrate)NotificationKey|NotificationRecord\(' | grep -E "$pkg|Key" | cut -c1-330 | tee -a "$said"
            adb shell dumpsys activity services "$pkg" | grep -A25 RingService | tee -a "$said" | head -30
            adb logcat -b events -d | grep -E "notification_(alert|enqueue|cancel)" | grep "$pkg" | cut -c1-260 | tail -20
          fi
          if [ "$c $way" = 'over today' ]; then row "$c $way #$n: seconds to silence" $((now - 9)) -le 15; else row "$c $way #$n: seconds to silence" $((now - 9)) -le 4; fi
          finish ;;
        vibrate | silent)
          ringer "$(echo $c | tr a-z A-Z)"; fresh; send $way; watch 40; say "$c $way #$n"
          if [ $c = vibrate ]; then row "$c $way #$n: looks without buzzing" $((seen - buzzed)) -le 1; else row "$c $way #$n: buzzes" $buzzed -eq 0; fi
          row "$c $way #$n: plays" $heard -eq 0
          ringer NORMAL; finish ;;
        buzz)
          ringer VIBRATE; fresh 70; for _ in 1 2 3 4; do message; sleep 3; done; plan='10 message
20 adb shell cmd notification post -t Hello other$RANDOM Another > /dev/null'
          send $way; watch 44; say "buzz $way #$n"
          row "buzz $way #$n: looks without buzzing" $((seen - buzzed)) -le 2
          ringer NORMAL; finish ;;
        dnd)
          for m in priority alarms none; do
            adb shell cmd notification set_dnd $m; fresh; send $way; watch 14; say "dnd $m $way #$n"
            row "dnd $m $way #$n: plays or buzzes" $((heard + buzzed)) -eq 0; finish
          done
          adb shell cmd notification set_dnd off ;;
        allowed) # Do Not Disturb that lets everyone's calls through: the policy as Android keeps it, changed while it is down.
          if [ $way$n = start1 ]; then
            pol=/data/system/notification_policy.xml
            adb shell cmd notification set_dnd priority; sleep 5
            adb shell stop; sleep 3
            adb shell "abx2xml $pol /data/local/tmp/p.xml && cp /data/local/tmp/p.xml /data/local/tmp/was.xml && sed -i -E 's/callsFrom=\"[0-9]\"/callsFrom=\"0\"/g; s/ calls=\"false\"/ calls=\"true\"/g; /<manual/s/callsFrom=\"[0-9]\"/callsFrom=\"1\"/' /data/local/tmp/p.xml && xml2abx /data/local/tmp/p.xml $pol && chown system:system $pol && restorecon $pol"
            adb shell "grep -oE '<(zen|allow|manual|zen_policy|disallow)[^>]*>' /data/local/tmp/p.xml | head -8" | cut -c1-400
            adb shell start; adb wait-for-device; sleep 10; until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
            sleep 45; key 82; adb shell wm dismiss-keyguard; ringer NORMAL
          fi
          note "zen $(adb shell settings get global zen_mode), $(adb shell dumpsys notification | grep -m1 -oE 'allowCalls=[a-z]+|priorityCategories=[A-Z_,]+|priorityCallSenders=[A-Z_]+' | tr '\n' ' ') $(adb shell dumpsys notification | grep -m1 -E 'mConsolidatedPolicy|consolidatedPolicy' | cut -c1-300)"
          fresh 15; for _ in 1 2 3 4; do message; sleep 3; done
          plan='10 message'; send $way; whole allowed $way "$n" ;;
        fifty)
          fresh 2; for _ in $(seq 55); do message; done; sleep 12
          note "up: $(adb shell dumpsys notification --noredact | grep -cE "NotificationRecord\(.*pkg=$pkg")"
          send $way; whole fifty $way "$n" 3 ;;
        refused)
          fresh; sleep 12; fcm_was=$(declare -f fcm); eval "$(echo "$fcm_was" | sed 's/^.*tempwhitelist.*$/    :;/')"
          send $way; whole refused $way "$n" 3; eval "$fcm_was" ;;
        restricted)
          adb shell cmd appops set "$pkg" RUN_ANY_IN_BACKGROUND ignore; fresh
          send $way; whole restricted $way "$n" 5
          adb shell cmd appops set "$pkg" RUN_ANY_IN_BACKGROUND allow ;;
        two)
          [ $way = today ] && continue
          fresh; send start; a=$ring_id; na=$number; sleep 6; send start; b=$ring_id; nb=$number
          ring_id=$a; number=$na; look; row "two #$n: the first sounds" $s -eq 1
          push_ring over; sleep 3
          ring_id=$b; number=$nb; plan=''; watch 50; say "two #$n, the second"
          row "two #$n: the second heard to its end, looks without" $((seen - heard)) -le 5
          row "two #$n: gone" $((s + u)) -eq 0; finish ;;
        second)
          [ $way = today ] && continue
          fresh; send start; a=$ring_id; na=$number; from=$began; sleep 6; send start
          push_ring over; sleep 3; adb logcat -b events -c
          ring_id=$a; number=$na; began=$from; plan=''; watch 50; say "second #$n, the first"
          row "second #$n: the first heard to its end, looks without" $((seen - heard)) -le 3
          row "second #$n: gone" $((s + u)) -eq 0; finish ;;
        twotoday) # Two calls at once, each pushed every 5 s; the first one's pushes stop, as when it is answered elsewhere.
          [ $way = start ] && continue
          fresh; send today; a=$ring_id; na=$number; first_pushes=$again; again=''; sleep 6; send today; b=$ring_id; nb=$number
          ring_id=$a; number=$na; look; row "twotoday #$n: the first sounds" $s -eq 1
          sleep 3; kill "$first_pushes" 2> /dev/null; stopped=$(date +%s)
          ring_id=$b; number=$nb
          plan=''; watch 47; say "twotoday #$n, the second ($((stopped - began)) s: the first's pushes stop)"
          row "twotoday #$n: the second heard after the first" $heard -ge 20
          finish ;;
        twomiss)
          [ $way = today ] && continue
          fresh; send start; a=$ring_id; na=$number; sleep 6; send start; b=$ring_id; nb=$number
          ring_id=$a; number=$na; push_ring miss; sleep 3
          ring_id=$b; number=$nb; plan=''; watch 47; say "twomiss #$n, the second"
          row "twomiss #$n: the second heard to its end, looks without" $((seen - heard)) -le 5
          finish ;;
        keytwo) # The first silenced with a volume key; a second comes and ends.
          [ $way = today ] && continue
          ringer NORMAL; fresh; send start; a=$ring_id; na=$number; from=$began; sleep 5; key 25; sleep 2
          look; row "keytwo #$n: the first silent after the key" $s -eq 0
          send start; sleep 5; look; note "keytwo #$n: the second sounds $s"; push_ring over; sleep 1
          ring_id=$a; number=$na; began=$from; plan=''; watch 47; say "keytwo #$n, the first"
          row "keytwo #$n: the first sounds again" $heard -eq 0
          finish ;;
        off) # The person turned calls off, on the channel before this one.
          [ $way$n = start1 ] || continue
          chans() { adb shell dumpsys notification --noredact | grep -E "NotificationChannel\\{?.*mId='calls(_ring)?'" | grep -oE "mId='[a-z_]+'|mImportance=-?[0-9]+|mUserLockedFields=[0-9]+|mUserVisibleTaskShown=[a-z]+" | tr '\n' ' '; }
          note "channels at first: $(chans)"
          pol=/data/system/notification_policy.xml
          sleep 5; adb shell stop; sleep 3
          adb shell "abx2xml $pol /data/local/tmp/p.xml && sed -i -E '/<channel id=\"calls_ring\"/d; /<channel id=\"calls\"/{s/ importance=\"[0-9]\"//; s/ locked=\"[0-9]*\"//; s/<channel /<channel importance=\"0\" locked=\"4\" /}' /data/local/tmp/p.xml && xml2abx /data/local/tmp/p.xml $pol && chown system:system $pol && restorecon $pol"
          note "$(adb shell "grep -E 'channel .*id=\"calls' /data/local/tmp/p.xml" | cut -c1-300)"
          adb shell start; adb wait-for-device; sleep 10; until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
          sleep 45; key 82; adb shell wm dismiss-keyguard; ringer NORMAL; fresh
          note "channels, calls off: $(chans)"
          for k in start today; do
            send $k; sleep 6; look; note "off, ring $k: sounds $s, notification up $u, channels: $(chans)"
            shade; shot "off-ring-$k"; adb shell cmd statusbar collapse
            row "off, ring $k: a notification is up" $u -eq 0
            stop_sending; push_ring over; sleep 5
          done
          finish ;;
        twolate) # Each pushed once; the first ends at its own time, the second 25 s after it.
          [ $way = today ] && continue
          fresh; send start; a=$ring_id; na=$number; sleep 25; send start; b=$ring_id; nb=$number
          ring_id=$a; number=$na; look; row "twolate #$n: the first sounds" $s -eq 1
          ring_id=$b; number=$nb; was=
          while look; [ "$now" -lt 24 ]; do [ "$s$u" = "$was" ] || note "      at $now s: s $s u $u"; was=$s$u; sleep 0.5; done
          plan=''; [ $u = 1 ] || trail "$b" "$nb"
          watch 50; say "twolate #$n, the second (its first one ends at 20 s)"
          row "twolate #$n: the second heard to its end, looks without" $((seen - heard)) -le 5
          row "twolate #$n: gone" $((s + u)) -eq 0; finish ;;
        keytoday) # As keytwo, each pushed every 5 s: the second ends as its pushes stop.
          [ $way = start ] && continue
          ringer NORMAL; fresh; send today; a=$ring_id; na=$number; from=$began; first_pushes=$again; again=''; sleep 5; key 25; sleep 2
          look; row "keytoday #$n: the first silent after the key" $s -eq 0
          send today; sleep 4; look; note "keytoday #$n: the second sounds $s"; stop_sending
          again=$first_pushes; ring_id=$a; number=$na; began=$from; sleep 9
          plan=''; watch 47; say "keytoday #$n, the first, the second gone"
          row "keytoday #$n: the first sounds or buzzes again" $((heard + buzzed)) -eq 0
          finish ;;
        awake) # Silenced with the volume key, the screen off, and answered elsewhere: who keeps the phone awake to end it?
          [ $way = start ] && continue
          ringer NORMAL; fresh; key 223; sleep 2; send today; sleep 5; key 25; sleep 4; stop_sending
          lock() { adb shell dumpsys power | grep -E "PARTIAL_WAKE_LOCK.*$pkg:ring" | grep -c . || true; }
          look; l=$(lock); note "awake #$n at $now s: sounds $s, up $u, wake lock $l"
          row "awake #$n: the lock is held" "$l" -eq 1
          t=0; while look; [ $u != 0 ] && [ "$now" -lt 50 ]; do sleep 0.6; done
          sleep 1; l=$(lock); note "awake #$n: gone at $now s, wake lock $l"
          row "awake #$n: gone at" "$now" -le 29
          row "awake #$n: the lock is let go" "$l" -eq 0
          key 224; adb shell wm dismiss-keyguard; finish ;;
        elsewhere) # The app used a moment ago and left, unlocked: pushes that only stop.
          [ $way = start ] && continue
          fresh; open "link?org=$north&to=/"; sleep 15; key 3; sleep 15; send today
          while look; [ "$now" -lt 12 ]; do sleep 0.3; done
          row "elsewhere #$n: heard before" $s -eq 1
          stop_sending
          t=0; while look; [ $((s + u)) != 0 ] && [ "$now" -lt 55 ]; do sleep 0.6; done
          note "elsewhere #$n: silent and gone at $now s, pushes stopped at 12 s"
          note "$(adb logcat -b events -d | grep -E 'am_freeze|am_unfreeze' | grep "$pkg" | cut -c1-120 | tail -4 | tr '\n' ' ')"
          row "elsewhere #$n: silent and gone at" "$now" -le 26
          finish ;;
        bundle | bundlelive | bundlemsg) # A phone without a connection for 15 s of the ring: the pushes that waited come together, the next ones on their time.
          [ $way = start ] && continue
          fresh; [ "$c" != bundlelive ] || { open "link?org=$north&to=/"; sleep 15; key 3; sleep 8; }
          [ "$c" != bundlemsg ] || message
          adb logcat -b events -c
          ring_id=$(cat /proc/sys/kernel/random/uuid); began=$(date +%s); number=$(num "$ring_id")
          body="{\"orgId\":\"$north\",\"kind\":\"call_incoming\",\"notificationId\":\"$ring_id\",\"callId\":\"$call\""
          (for _ in 1 2 3; do fcm 'Ada is calling you' calls "$body}" & done; wait
           for k in 1 2 3 4; do while [ $(($(date +%s) - began)) -lt $((k * 5)) ]; do sleep 0.3; done; fcm 'Ada is calling you' calls "$body}"; done) &
          again=$!; plan=''; watch 28 25; say "$c #$n"
          row "$c #$n: looks without its sound" $((seen - heard)) -le 3
          finish ;;
        reboot)
          [ $way = today ] && [ "$n" -gt 1 ] && continue
          adb reboot; adb wait-for-device; until [ "$(adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; do sleep 2; done
          adb root > /dev/null 2>&1; adb wait-for-device; sleep 25; key 82; adb shell wm dismiss-keyguard
          note "up for $(adb shell cat /proc/uptime | cut -d. -f1) s"
          send $way; sleep 2; shot "heard-reboot-$way-$n"; whole reboot $way "$n" 3 ;;
      esac
    done
  done
done
stop_sending
adb logcat -d -v time '*:W' | grep -iE "agentes|pushfaces|ForegroundService|startForeground" | tail -300 > "$out/heard-log.txt"
