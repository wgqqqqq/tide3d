#!/bin/sh
# A local arm64 NativeActivity APK, signed only with a throwaway development key.
set -eu
cd "$(dirname "$0")/../.."
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
ndk=${ANDROID_NDK_HOME:-$sdk/ndk/27.2.12479018}
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
platform="$sdk/platforms/android-35/android.jar"
if [ -z "${JAVA_HOME:-}" ] && [ -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]; then
    JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    export JAVA_HOME
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi
case $(uname -s) in
    Darwin) host=darwin-x86_64 ;;
    Linux) host=linux-x86_64 ;;
    *) echo "Build on macOS or Linux" >&2; exit 1 ;;
esac
bin=$ndk/toolchains/llvm/prebuilt/$host/bin
export CC_aarch64_linux_android="$bin/aarch64-linux-android26-clang"
export CXX_aarch64_linux_android="${CC_aarch64_linux_android}++"
export AR_aarch64_linux_android="$bin/llvm-ar"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384"
for file in "$CC_aarch64_linux_android" "$tools/aapt2" "$tools/apksigner" "$tools/zipalign" "$platform"; do
    [ -f "$file" ] || { echo "Missing $file" >&2; exit 1; }
done
cargo_bin=${CARGO:-cargo}
if command -v rustup >/dev/null && active_cargo=$(rustup which cargo); then
    cargo_bin=${CARGO:-$active_cargo}
    # Direct Cargo can run the rustup proxy inside a dependency whose
    # rust-toolchain.toml selects nightly (e.g. simd_cesu8). Keep one compiler.
    if [ "$cargo_bin" = "$active_cargo" ] && [ -z "${RUSTC:-}" ]; then
        RUSTC=$(rustup which rustc)
        export RUSTC
    fi
fi
out=$PWD/target/mobile
target=aarch64-linux-android
profile=debug
apk="$out/TideIsland-debug.apk"
case "${TIDE_SCENE:-island}" in
    island) set -- ;;
    mission) set -- --features mission ;;
    expedition) set -- --features expedition; apk="$out/TideExpedition-debug.apk" ;;
    aurora) set -- --features aurora; apk="$out/TideAurora-debug.apk" ;;
    compare)
        profile=release
        set -- --features compare --release
        apk="$out/TideCompare-debug.apk"
        sh examples/mobile/compare-assets.sh "$out/compare-assets"
        ;;
    packet)
        set -- --features packet --release
        profile=release
        apk="$out/TidePacket-debug.apk"
        mkdir -p "$out/packet-assets"
        cp "${TIDE_PACKET:?Set TIDE_PACKET to a trusted local .tide file}" "$out/packet-assets/view.tide"
        ;;
    js|game|probe)
        set -- --features js --release
        profile=release
        apk="$out/TideThree-debug.apk"
        if [ "$(uname -s)" = Darwin ]; then
            export LIBCLANG_PATH=${LIBCLANG_PATH:-$(dirname "$(xcrun --find clang)")/../lib}
        fi
        export BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android="--target=aarch64-linux-android26 --sysroot=$bin/../sysroot ${BINDGEN_EXTRA_CLANG_ARGS_aarch64_linux_android:-}"
        if [ "$TIDE_SCENE" = game ]; then
            apk="$out/TideGame-debug.apk"
            if [ "${TIDE_GAME_TIMELINE:-0}" = 1 ]; then apk="$out/TideSoak-debug.apk"; fi
        else
            if [ "$TIDE_SCENE" = probe ]; then apk="$out/TideProbe-debug.apk"; fi
            node examples/mobile/js.mjs stage "$out/$TIDE_SCENE-assets"
        fi
        ;;
    *) echo "Expected TIDE_SCENE=island, mission, expedition, aurora, js, game, probe, packet or compare" >&2; exit 1 ;;
esac
if [ "${TIDE_ANDROID_EMULATOR:-0}" = 1 ]; then
    apk="${apk%-debug.apk}-emulator.apk"
fi
"$cargo_bin" build "$@" --target-dir "$out" --locked -p tide3d-mobile --target "$target" --lib
mkdir -p "$out/apk/lib/arm64-v8a"
manifest=examples/mobile/android/AndroidManifest.xml
set --
case "${TIDE_SCENE:-island}" in
    compare|js|game|probe|packet)
        label=Compare
        package="$TIDE_SCENE"
        assets="$out/$TIDE_SCENE-assets"
        if [ "$TIDE_SCENE" = packet ]; then label=Packet; fi
        if [ "$TIDE_SCENE" = js ]; then label=JS; fi
        if [ "$TIDE_SCENE" = probe ]; then label=Probe; fi
        if [ "$TIDE_SCENE" = game ]; then
            label=Game
            if [ "${TIDE_GAME_TIMELINE:-0}" = 1 ]; then
                label=Soak
                package=soak
            fi
            assets=${TIDE_JS_OUT:?Run tools/three/native/mobile-game.mjs with a trusted bundle}
        fi
        sed -e "s/dev.tide3d.island/dev.tide3d.$package/" \
            -e "s/android:label=\"Tide3D\"/android:label=\"Tide3D $label\" android:debuggable=\"true\"/" \
            -e 's/<activity /<activity android:screenOrientation="sensorLandscape" /' \
            "$manifest" > "$out/apk/AndroidManifest.xml"
        manifest="$out/apk/AndroidManifest.xml"
        set -- -A "$assets"
        ;;
    expedition|aurora)
        sed -e "s/dev.tide3d.island/dev.tide3d.$TIDE_SCENE/" \
            -e "s/android:label=\"Tide3D\"/android:label=\"Tide3D $TIDE_SCENE\"/" \
            "$manifest" > "$out/apk/AndroidManifest.xml"
        manifest="$out/apk/AndroidManifest.xml"
        ;;
esac
"$tools/aapt2" link "$@" -I "$platform" --manifest "$manifest" \
    -o "$out/apk/unsigned.apk"
cd "$out/apk"
"$bin/llvm-strip" --strip-unneeded "$out/$target/$profile/libtide3d_mobile.so" -o lib/arm64-v8a/libtide3d_mobile.so
zip -q -0 unsigned.apk lib/arm64-v8a/libtide3d_mobile.so
"$tools/zipalign" -f -P 16 4 unsigned.apk aligned.apk
if [ ! -f local-debug.p12 ]; then
    keytool -genkeypair -keystore local-debug.p12 -storetype PKCS12 -storepass android \
        -alias local-debug -keyalg RSA -keysize 2048 -validity 365 -dname "CN=Tide3D Local Debug"
fi
"$tools/apksigner" sign --ks local-debug.p12 --ks-pass pass:android --out "$apk" aligned.apk
"$tools/apksigner" verify "$apk"
"$tools/zipalign" -c -P 16 4 "$apk"
echo "Built $apk"
