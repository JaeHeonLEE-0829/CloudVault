FFmpeg n8.1.4 (x64, LGPL build, static), ffmpeg.exe only, shipped with CloudVault to make video thumbnails (v13.12).
Source of the build: github.com/BtbN/FFmpeg-Builds, asset ffmpeg-n8.1-latest-win64-lgpl-8.1.zip (build of 2026-12-11, version string n8.1.4-18-g22b33bc196-20261211),
  zip 171,095,780 bytes, SHA-256 FDEE8929AD02699EC92AA4B6561DB4341C4B6516378E1D826ABE79A3AB020C5D. Only bin\ffmpeg.exe and LICENSE.txt are used.
ffmpeg.exe  134,102,528 bytes  SHA-256 493E84486FE255AB55FA7E853DC2C78390A870F34EE1586E416CA6F6F54763EA
Licence: LICENSE.txt (GNU LGPL v3; this build has no GPL libraries: --disable-libx264 --disable-libx265, no --enable-gpl).
FFmpeg's source code: https://ffmpeg.org/download.html (release n8.1) and the build scripts at https://github.com/BtbN/FFmpeg-Builds .
CloudVault runs ffmpeg.exe as a separate program (never linked), only to read one picture out of a video.
ffmpeg.exe is not in git (over GitHub's 100 MB limit): scripts/fetch-ffmpeg.mjs puts it here, checked against the hashes above.
The app compares the SHA-256 once per start before its first use (src/main/vault/videoThumb.ts).
To update: the files, this text, scripts/fetch-ffmpeg.mjs and VIDEO_FFMPEG_SHA256 together.
