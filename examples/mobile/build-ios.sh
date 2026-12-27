#!/bin/sh
# Apple Silicon simulator bundle. A device needs the app owner's signing identity.
set -eu
cd "$(dirname "$0")/../.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
export IPHONEOS_DEPLOYMENT_TARGET=15.0
target=aarch64-apple-ios-sim
out=$PWD/target/mobile
app=$out/TideIsland.app
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
cargo_bin=${CARGO:-cargo}
if [ -z "${CARGO:-}" ] && command -v rustup >/dev/null; then
    cargo_bin=$(rustup which cargo)
fi
case "${TIDE_SCENE:-island}" in
    island) set -- ;;
    mission) set -- --features mission ;;
    *) echo "Expected TIDE_SCENE=island or mission" >&2; exit 1 ;;
esac
"$cargo_bin" build "$@" --target-dir "$out" --locked -p tide3d-mobile --target "$target" --lib
mkdir -p "$app"
cp examples/mobile/ios/Info.plist "$app/"
xcrun --sdk iphonesimulator clang -target arm64-apple-ios15.0-simulator -isysroot "$sdk" \
    examples/mobile/ios/main.c "$out/$target/debug/libtide3d_mobile.a" -o "$app/TideIsland" \
    -Wl,-dead_strip -lobjc -lc++ -framework CoreFoundation -framework Foundation \
    -framework CoreGraphics -framework Metal -framework UIKit -framework QuartzCore \
    -framework Security
codesign --force --sign - "$app"
codesign --verify "$app"
echo "Built $app"
