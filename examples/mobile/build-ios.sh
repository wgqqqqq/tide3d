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
    expedition) set -- --features expedition; app=$out/TideExpedition.app ;;
    aurora) set -- --features aurora; app=$out/TideAurora.app ;;
    compare) set -- --features compare --release; app=$out/TideCompare.app ;;
    *) echo "Expected TIDE_SCENE=island, mission, expedition, aurora or compare" >&2; exit 1 ;;
esac
"$cargo_bin" build "$@" --target-dir "$out" --locked -p tide3d-mobile --target "$target" --lib
mkdir -p "$app"
cp examples/mobile/ios/Info.plist "$app/"
case "${TIDE_SCENE:-island}" in
    expedition|aurora|compare)
        plutil -replace CFBundleIdentifier -string "dev.tide3d.$TIDE_SCENE" "$app/Info.plist"
        plutil -replace CFBundleDisplayName -string "Tide3D $TIDE_SCENE" "$app/Info.plist"
        ;;
esac
profile=debug
if [ "${TIDE_SCENE:-island}" = compare ]; then
    profile=release
    plutil -remove UISupportedInterfaceOrientations.0 "$app/Info.plist"
    for name in instancing_scatter performance_renderbundle lights_dynamic Flower; do
        glb="target/compare/$name.glb"
        [ -f "$glb" ] || { echo "Prepare $glb with cargo tide bench examples first" >&2; exit 1; }
        cp "$glb" "$app/"
    done
fi
xcrun --sdk iphonesimulator clang -target arm64-apple-ios15.0-simulator -isysroot "$sdk" \
    examples/mobile/ios/main.c "$out/$target/$profile/libtide3d_mobile.a" -o "$app/TideIsland" \
    -Wl,-dead_strip -lobjc -lc++ -framework CoreFoundation -framework Foundation \
    -framework CoreGraphics -framework Metal -framework UIKit -framework QuartzCore \
    -framework Security
codesign --force --sign - "$app"
codesign --verify "$app"
echo "Built $app"
