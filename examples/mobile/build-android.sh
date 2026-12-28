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
if [ -z "${CARGO:-}" ] && command -v rustup >/dev/null; then
    cargo_bin=$(rustup which cargo)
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
        mkdir -p "$out/compare-assets"
        for name in instancing_scatter performance_renderbundle lights_dynamic Flower; do
            glb="target/compare/$name.glb"
            [ -f "$glb" ] || { echo "Prepare $glb with cargo tide bench examples first" >&2; exit 1; }
            cp "$glb" "$out/compare-assets/"
        done
        ;;
    *) echo "Expected TIDE_SCENE=island, mission, expedition, aurora or compare" >&2; exit 1 ;;
esac
if [ "${TIDE_ANDROID_EMULATOR:-0}" = 1 ]; then
    apk="${apk%-debug.apk}-emulator.apk"
fi
"$cargo_bin" build "$@" --target-dir "$out" --locked -p tide3d-mobile --target "$target" --lib
mkdir -p "$out/apk/lib/arm64-v8a"
manifest=examples/mobile/android/AndroidManifest.xml
set --
case "${TIDE_SCENE:-island}" in
    compare)
        sed -e 's/dev.tide3d.island/dev.tide3d.compare/' \
            -e 's/android:label="Tide3D"/android:label="Tide3D Compare" android:debuggable="true"/' \
            -e 's/<activity /<activity android:screenOrientation="sensorLandscape" /' \
            "$manifest" > "$out/apk/AndroidManifest.xml"
        manifest="$out/apk/AndroidManifest.xml"
        set -- -A "$out/compare-assets"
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
