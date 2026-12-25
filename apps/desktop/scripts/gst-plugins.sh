#!/usr/bin/env bash
# The GStreamer plugins the AppImage carries (tauri.linux.conf.json, bundleMediaFramework), copied into a folder for
# linuxdeploy's plugin (GSTREAMER_PLUGINS_DIR):
#
#   bash apps/desktop/scripts/gst-plugins.sh <new folder>
#
# Only what WebKitGTK plays and what our pages send: MP4, WebM, Ogg, MP3, WAV and their codecs, and a sound output.
# - GStreamer reads every plugin again at each opening (an AppImage is mounted somewhere new each time) while the page
#   waits: all 240 of them held it for seconds, these for well under one.
# - `nice` and `webrtc` stay out: the AppImage never had WebRTC, and the site offers the browser for a call.
# - None may load libsoup 2: WebKitGTK is on libsoup 3 and ends the page's process when it finds both.
set -euo pipefail

out=${1:?usage: gst-plugins.sh <new folder>}
from=/usr/lib/$(uname -m)-linux-gnu/gstreamer-1.0
mkdir -p "$out"
for name in aom app audioconvert audiofx audiomixer audioparsers audiorate audioresample audiotestsrc autodetect \
  coreelements debugutilsbad deinterlace encoding gio id3demux id3tag interleave isomp4 jpeg level libav matroska \
  mpg123 multifile ogg opengl openh264 opus opusparse playback png pulseaudio replaygain subparse theora transcode \
  typefindfunctions videoconvertscale videofilter videoparsersbad videorate volume vorbis vpx wavenc wavparse; do
  # -L: a plugin may be a link to its versioned file.
  cp -L "$from/libgst$name.so" "$out/"
done
for so in "$out"/*.so; do
  # Into a variable: `ldd | grep -q` under pipefail can fail on a match.
  needs=$(ldd "$so")
  if [[ $needs == *libsoup-2* ]]; then
    echo "$so loads libsoup 2, which ends a WebKitGTK page" >&2
    exit 1
  fi
done
