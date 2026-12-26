# GStreamer

The Linux AppImage carries the GStreamer plugins WebKitGTK plays clips and voice messages with, and the libraries they need, FFmpeg's among them, as Ubuntu 22.04 packages them, unchanged. `apps/desktop/scripts/gst-plugins.sh` names the plugins. The deb carries none: it uses the system's.

- GStreamer and its plugins: LGPL-2.1-or-later for the most part. FFmpeg as Ubuntu builds it: GPL-2.0-or-later.
- `gstreamer1.0-*.txt`: each plugin package's own copyright file, added by the build. The libraries' are in the AppImage's `usr/share/doc`.
- Sources: Ubuntu's archive, `apt-get source gst-plugins-base1.0 gst-plugins-good1.0 gst-plugins-bad1.0 gst-libav1.0 ffmpeg` on Ubuntu 22.04, or https://launchpad.net/ubuntu/jammy/+source/ffmpeg and the others by name.
