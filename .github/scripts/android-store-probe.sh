# shellcheck shell=bash disable=SC2154
set -- "$1" "$2" store-heard-none
. "$(dirname "$0")/android-store-heard.sh"
for n in 1 2; do
  fresh; adb logcat -c; send start; sleep 1
  for _ in 1 2 3 4; do look; echo "at $now: s $s v $v u $u"; adb shell dumpsys notification --noredact | grep -A12 "NotificationRecord(.*$pkg" | grep -E "Record\(|flags=|Vibrat|sound|group|intercept" | cut -c1-300; sleep 1.5; done
  adb logcat -b events -d | grep -E "notification_|am_(create|destroy)_service|am_crash|am_proc" | grep "$pkg" | cut -c1-260 | head -40
  adb logcat -d -v time | grep -iE "NotificationService|RingtonePlayer|vol\.|volume|AudioService|AS\." | cut -c1-200 | head -40
  adb shell dumpsys audio | grep -A8 -E "STREAM_RING|STREAM_NOTIFICATION" | head -20
done
