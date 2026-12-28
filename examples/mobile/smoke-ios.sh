#!/bin/sh
# Exercise a real UIKit background/foreground transition on a disposable simulator.
set -eu
cd "$(dirname "$0")/../.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
name=${1:-TideExpedition}
case "$name" in
    TideIsland|TideExpedition|TideAurora) ;;
    *) echo "Expected TideIsland, TideExpedition or TideAurora" >&2; exit 1 ;;
esac
app="$PWD/target/mobile/$name.app"
[ -d "$app" ] || { echo "Build $app first" >&2; exit 1; }
out=$(mktemp -d "$PWD/target/mobile/$name-smoke.XXXXXX")
echo "Saving simulator diagnostics to $out"
sim() { xcrun simctl "$@"; }
device=${TIDE_IOS_DEVICE:-com.apple.CoreSimulator.SimDeviceType.iPhone-16}
runtime=${TIDE_IOS_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-18-6}
udid=$(sim create "Tide3D test $$" "$device" "$runtime")
cleanup() {
    sim shutdown "$udid" >/dev/null 2>&1 || true
    sim delete "$udid"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
sim boot "$udid"
sim bootstatus "$udid" > "$out/boot.log"
sim install "$udid" "$app"
bundle=$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")
first=$(sim launch --stderr="$out/game.log" "$udid" "$bundle")
wait_for_frame() {
    for _ in $(seq 1 90); do
        if grep -qE 'Tide3D (GPU|game|window) error|panicked at' "$out/game.log" 2>/dev/null; then
            tail -20 "$out/game.log" >&2
            exit 1
        fi
        count=$(grep -c '^Tide3D presented ' "$out/game.log" 2>/dev/null || true)
        if [ "${count:-0}" -ge "$1" ]; then
            # Let UIKit finish its foreground transition before capturing the view.
            sleep 1
            sim io "$udid" screenshot "$out/$2.png"
            return
        fi
        sleep 1
    done
    echo "No frame after $2" >&2
    tail -20 "$out/game.log" >&2
    exit 1
}
wait_for_frame 1 launch
sim launch "$udid" com.apple.mobilecal > /dev/null
sleep 4
resumed=$(sim launch "$udid" "$bundle")
[ "$first" = "$resumed" ] || { echo "Process changed during resume" >&2; exit 1; }
wait_for_frame 2 resume
echo "$first presented again after backgrounding"
