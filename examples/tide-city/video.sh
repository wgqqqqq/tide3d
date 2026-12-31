#!/bin/sh
# From repository root, after pack.mjs. Capture actual game frames at fixed simulation times.
set -eu
node examples/tide-city/replay.mjs video
cd target/tide-city
ffmpeg -hide_banner -loglevel error -y -framerate 30 -i 'clip/%04d.jpg' \
  -f f32le -ar 48000 -ac 1 -i drive.f32 -c:v libx264 -preset fast -pix_fmt yuv420p \
  -threads 6 -crf 20 -maxrate 9M -bufsize 16M -movflags +faststart -c:a aac -b:a 128k -af volume=3 -shortest '潮汐之城.mp4'
