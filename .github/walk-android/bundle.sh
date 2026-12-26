#!/usr/bin/env bash
# bundle.sh <name>: the phone's JavaScript as it stands, in the emulator app of an earlier run, at $RUNNER_TEMP/<name>.apk.
set -euo pipefail
name="$1"
work="$RUNNER_TEMP/$name"
mkdir -p "$work/swap/assets"
cd apps/mobile
entry=$(node -e "require('expo/scripts/resolveAppEntry')" "$PWD" android absolute | tail -n 1)
bunx expo export:embed --platform android --dev false ${NOMIN:+--minify false} ${2:-} \
  --entry-file "$entry" --bundle-output "$work/index.android.bundle" --assets-dest "$work/res" | tail -n 4
grep -qF '[pictures] settled' "$work/index.android.bundle"
hermesc=$(ls ../../node_modules/.bun/hermes-compiler@*/node_modules/hermes-compiler/hermesc/linux64-bin/hermesc | head -1)
"$hermesc" -emit-binary -max-diagnostic-width=80 -O -out "$work/swap/assets/index.android.bundle" "$work/index.android.bundle" 2>&1 | tail -n 2
tools="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -1)"
cp "$BUILT_APK" "$work/work.apk"
zip -q -d "$work/work.apk" assets/index.android.bundle
(cd "$work/swap" && zip -q -0 "$work/work.apk" assets/index.android.bundle)
"$tools/zipalign" -f -p 4 "$work/work.apk" "$work/aligned.apk"
[ -f "$RUNNER_TEMP/debug.keystore" ] || keytool -genkeypair -keystore "$RUNNER_TEMP/debug.keystore" -storepass android \
  -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 30 -dname "CN=Android Debug,O=Android,C=US"
"$tools/apksigner" sign --ks "$RUNNER_TEMP/debug.keystore" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$RUNNER_TEMP/$name.apk" "$work/aligned.apk"
rm -rf "$work"
ls -la "$RUNNER_TEMP/$name.apk"
