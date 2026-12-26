#!/usr/bin/env bash
# A phone of 360 x 780 dp at twice the pixels: what the film records is what the software GPU can draw in time.
set -euo pipefail
file=$(find "${ANDROID_AVD_HOME:-$HOME/.android/avd}" "$HOME/.android/avd" "$HOME/.config/.android/avd" -name config.ini 2> /dev/null | head -1 || true)
test -f "$file"
sed -i -E '/^hw\.lcd\.(width|height|density)|^skin\.|^showDeviceFrame|^hw\.keyboard/d' "$file"
cat >> "$file" <<'C'
hw.lcd.width=720
hw.lcd.height=1560
hw.lcd.density=320
skin.name=720x1560
skin.path=720x1560
showDeviceFrame=no
hw.keyboard=no
C
cat "$file"
