#!/bin/sh
# Serial game regression after building the SDK and release tide-js.
set -eu
umask 077
usage() {
  echo "Usage: sh tools/three/reference/desktop.sh [all|city|hill|ox] [both|web|macos]" >&2
  exit 2
}
[ "$#" -le 2 ] || usage
case "${1:-all}" in
  all) games="city hill ox" ;;
  city|hill|ox) games=$1 ;;
  *) usage ;;
esac
host=${2:-both}
case "$host" in
  web) ;;
  both|macos)
    [ "$(uname -s)" = Darwin ] || { echo "For browser checks alone select web" >&2; exit 2; }
    [ -x "${TIDE_JS_BIN:-target/release/tide-js}" ] || { echo "Build release tide-js first" >&2; exit 2; }
    ;;
  *) usage ;;
esac
city=${TIDE_CITY_DIR:-../qiushi-city/game}
hill=${TIDE_HILL_DIR:-../hillclimb}
ox=${TIDE_OX_DIR:-../ox-alpha-3d-game}
if [ -n "${TIDE_DESKTOP_OUT:-}" ]; then
  root=$TIDE_DESKTOP_OUT
  mkdir "$root"
else
  mkdir -p target/reference
  root=$(mktemp -d target/reference/desktop.XXXXXXXX)
fi
echo "Local test files in $root"
export TIDE_REQUIRE_GAME=1 TIDE_CAPTURE=0
unset TIDE_JS_OUT TIDE_WALK TIDE_FIXED TIDE_SAMPLES
ref=tools/three/reference
if [ "$host" != web ]; then
  for game in $games; do
    dir="$root/$game"
    (
      export TIDE_JS_OUT="$dir"
      case "$game" in
        city) node tools/three/native/application.mjs "$city" --walk ;;
        hill) node "$ref/hill-native.mjs" "$hill" ;;
        ox) node "$ref/ox.mjs" "$ox" native ;;
      esac
      node tools/three/native/mac.mjs entry
      result="$dir/results/macos/entry.json"
      node tools/three/native/profile.mjs "$result" > "$root/$game-profile.json"
      case "$game" in
        city) node tools/campus/replay-probe.mjs macos > "$root/walk.json" ;;
        hill) node "$ref/hill-native.mjs" --verify "$result" ;;
      esac
    )
  done
fi
if [ "$host" != macos ]; then
  for game in $games; do
    case "$game" in
      city)
        TIDE_FIXED=1 TIDE_SAMPLES=60 TIDE_JS_OUT="$root/web-a" node tools/campus/runtime.mjs "$city" strict three
        TIDE_FIXED=1 TIDE_SAMPLES=60 TIDE_JS_OUT="$root/web-b" node tools/campus/runtime.mjs "$city" three strict
        node tools/campus/compare-runtime.mjs "after=$root/web-a" "after=$root/web-b" \
          "three=$root/web-a" "three=$root/web-b" > "$root/web-city.json"
        TIDE_WALK=1 TIDE_JS_OUT="$root/route" node tools/campus/runtime.mjs "$city" strict three
        ;;
      hill) TIDE_HILL_OUT="$root/web-hill" node "$ref/hill.mjs" "$hill" three tide ;;
      ox)
        TIDE_JS_OUT="$root/web-ox" node "$ref/ox.mjs" "$ox" three tide
        if [ "$host" = both ]; then
          TIDE_JS_OUT="$root/ox" node "$ref/verify-ox.mjs" "$root/web-ox/tide.json" macos
        fi
        ;;
    esac
  done
fi
echo "Verified $games ($host) in $root"
