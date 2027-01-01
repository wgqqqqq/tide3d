#!/bin/sh
# Simulator by default. TIDE_IOS_DEVICE=1 emits a separate unsigned device bundle.
set -eu
cd "$(dirname "$0")/../.."
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Applications/Xcode.app/Contents/Developer ]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
export IPHONEOS_DEPLOYMENT_TARGET=15.0
out=$PWD/target/mobile
build=$out
target=aarch64-apple-ios-sim
platform=iphonesimulator
triple=arm64-apple-ios15.0-simulator
if [ "${TIDE_IOS_DEVICE:-0}" = 1 ]; then
    out=$out/device
    target=aarch64-apple-ios
    platform=iphoneos
    triple=arm64-apple-ios15.0
fi
app=$out/TideIsland.app
sdk=$(xcrun --sdk "$platform" --show-sdk-path)
cargo_bin=${CARGO:-cargo}
if command -v rustup >/dev/null && active_cargo=$(rustup which cargo); then
    cargo_bin=${CARGO:-$active_cargo}
    # Direct Cargo can run the rustup proxy inside a dependency whose
    # rust-toolchain.toml pins an older toolchain. Keep one compiler.
    if [ "$cargo_bin" = "$active_cargo" ] && [ -z "${RUSTC:-}" ]; then
        RUSTC=$(rustup which rustc)
        export RUSTC
    fi
fi
case "${TIDE_SCENE:-island}" in
    island) set -- ;;
    mission) set -- --features mission ;;
    expedition) set -- --features expedition; app=$out/TideExpedition.app ;;
    aurora) set -- --features aurora; app=$out/TideAurora.app ;;
    compare) set -- --features compare --release; app=$out/TideCompare.app ;;
    packet) set -- --features packet --release; app=$out/TidePacket.app ;;
    js|game|probe)
        set -- --features js --release
        app=$out/TideThree.app
        if [ "$TIDE_SCENE" = probe ]; then app=$out/TideProbe.app; fi
        if [ "$TIDE_SCENE" = game ]; then app=$out/TideGame.app; fi
        if [ "$TIDE_SCENE" = game ] && [ "${TIDE_GAME_TIMELINE:-0}" = 1 ]; then app=$out/TideSoak.app; fi
        # rquickjs-sys generates bindings from the target SDK on mobile.
        export LIBCLANG_PATH=${LIBCLANG_PATH:-$(dirname "$(xcrun --find clang)")/../lib}
        if [ "$platform" = iphoneos ]; then
            export BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios="--target=$triple -isysroot $sdk ${BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios:-}"
        else
            export BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios_sim="--target=$triple -isysroot $sdk ${BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios_sim:-}"
        fi
        ;;
    *) echo "Expected TIDE_SCENE=island, mission, expedition, aurora, js, game, probe, packet or compare" >&2; exit 1 ;;
esac
"$cargo_bin" build "$@" --target-dir "$build" --locked -p tide3d-mobile --target "$target" --lib
mkdir -p "$app"
cp examples/mobile/ios/Info.plist "$app/"
case "${TIDE_SCENE:-island}" in
    expedition|aurora|compare|js|game|probe|packet)
        plutil -replace CFBundleIdentifier -string "dev.tide3d.$TIDE_SCENE" "$app/Info.plist"
        plutil -replace CFBundleDisplayName -string "Tide3D $TIDE_SCENE" "$app/Info.plist"
        ;;
esac
profile=debug
if [ "${TIDE_SCENE:-island}" = compare ]; then
    profile=release
    plutil -remove UISupportedInterfaceOrientations.0 "$app/Info.plist"
    sh examples/mobile/compare-assets.sh "$app"
elif [ "${TIDE_SCENE:-island}" = packet ]; then
    profile=release
    plutil -remove UISupportedInterfaceOrientations.0 "$app/Info.plist"
    cp "${TIDE_PACKET:?Set TIDE_PACKET to a trusted local .tide file}" "$app/view.tide"
elif [ "${TIDE_SCENE:-island}" = game ]; then
    profile=release
    if [ "${TIDE_GAME_TIMELINE:-0}" = 1 ]; then
        plutil -replace CFBundleIdentifier -string dev.tide3d.soak "$app/Info.plist"
        plutil -replace CFBundleDisplayName -string "Tide3D Soak" "$app/Info.plist"
    fi
    plutil -remove UISupportedInterfaceOrientations.0 "$app/Info.plist"
    assets=${TIDE_JS_OUT:?Run tools/three/native/mobile-game.mjs with a trusted bundle}
    cp "$assets/manifest.json" "$assets/game.js" "$assets/THREE-LICENSE.txt" "$app/"
    if [ -f "$assets/asset-manifest.json" ]; then
        cp "$assets/asset-manifest.json" "$app/"
        rm -rf "$app/assets"
        if [ -d "$assets/assets" ]; then cp -R "$assets/assets" "$app/assets"; fi
    fi
elif [ "${TIDE_SCENE:-island}" = js ] || [ "${TIDE_SCENE:-island}" = probe ]; then
    profile=release
    plutil -remove UISupportedInterfaceOrientations.0 "$app/Info.plist"
    node examples/mobile/js.mjs stage "$app"
fi
set --
case "${TIDE_SCENE:-island}" in
    js|game|probe) set -- -framework CoreText ;;
esac
xcrun --sdk "$platform" clang -target "$triple" -isysroot "$sdk" "$@" \
    examples/mobile/ios/main.c "$build/$target/$profile/libtide3d_mobile.a" -o "$app/TideIsland" \
    -Wl,-dead_strip -lobjc -lc++ -framework CoreFoundation -framework Foundation \
    -framework CoreGraphics -framework Metal -framework UIKit -framework QuartzCore \
    -framework Security -framework AudioToolbox
if [ "$platform" = iphoneos ]; then
    echo "Built $app (requires development provisioning and signing)"
else
    codesign --force --sign - "$app"
    codesign --verify "$app"
    echo "Built $app"
fi
