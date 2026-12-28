#!/bin/sh
# Pack one trusted, self-contained HTML file for a local system-WebView comparison.
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || [ ! -f "$1" ] || [ ! -s "$1" ] ||
    { [ "$#" = 2 ] && [ "$2" != --build-only ]; }; then
    echo "Usage: sh tools/three/reference/android/run.sh PAGE.html [--build-only]" >&2
    exit 2
fi
dir=$(cd "$(dirname "$0")" && pwd)
base="$dir/../../../../target/reference/android"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS:-36.0.0}"
platform="$sdk/platforms/android-35/android.jar"
if [ -z "${JAVA_HOME:-}" ] && [ -d "/Applications/Android Studio.app/Contents/jbr/Contents/Home" ]; then
    JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    export JAVA_HOME
fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi

mkdir -p "$base"
base=$(cd "$base" && pwd)
out=$(mktemp -d "$base/run-XXXXXX")
echo "Android WebView output $out"
mkdir "$out/assets" "$out/classes"
cp "$1" "$out/assets/index.html"
cd "$out"
"$tools/aapt2" link -I "$platform" -A assets --manifest "$dir/AndroidManifest.xml" -o unsigned.apk
javac --release 11 -classpath "$platform" -d classes "$dir/MainActivity.java"
"$tools/d8" --lib "$platform" --min-api 26 --output . classes/dev/tide3d/reference/*.class
zip -q -0 unsigned.apk classes.dex
"$tools/zipalign" -f 4 unsigned.apk aligned.apk
key="$base/local-debug.p12"
if [ ! -f "$key" ]; then
    keytool -genkeypair -keystore "$key" -storetype PKCS12 -storepass android \
        -alias local-debug -keyalg RSA -keysize 2048 -validity 365 -dname "CN=Local WebView Debug"
fi
apk="$out/reference.apk"
"$tools/apksigner" sign --ks "$key" --ks-pass pass:android --out "$apk" aligned.apk
"$tools/apksigner" verify "$apk"
"$tools/aapt" dump badging "$apk" >manifest.txt
pkg=dev.tide3d.reference
grep -Fq "package: name='$pkg' " manifest.txt
if grep -q 'android.permission.INTERNET' manifest.txt; then exit 1; fi
unzip -p "$apk" assets/index.html | cmp - assets/index.html
shasum -a 256 assets/index.html reference.apk >hashes.txt
cat hashes.txt
if [ "$#" = 2 ]; then exit 0; fi

serial=${ANDROID_SERIAL:-emulator-5554}
case "$serial" in emulator-[0-9]*) ;; *) echo "Use an arm64 emulator" >&2; exit 1 ;; esac
adb() { "$sdk/platform-tools/adb" -s "$serial" "$@"; }
[ "$(adb shell getprop ro.kernel.qemu)" = 1 ]
[ "$(adb shell getprop ro.product.cpu.abi)" = arm64-v8a ]
[ "$(adb shell getprop sys.boot_completed)" = 1 ]
adb install --no-incremental -r "$apk"
adb shell am start -W -n "$pkg/.MainActivity" >launch.txt
cat launch.txt
grep -Fq 'Status: ok' launch.txt
pid=$(adb shell pidof "$pkg")
echo "WebView process $pid"
# Stream only this process. Avoid issuing repeated adb calls during the timed sample.
"$sdk/platform-tools/adb" -s "$serial" logcat --pid "$pid" -s TideWebView AndroidRuntime >console.log &
logger=$!
trap 'kill "$logger" 2>/dev/null || true; wait "$logger" 2>/dev/null || true' EXIT
failed() { grep -Eq 'FATAL EXCEPTION|Renderer gone|Resource error' console.log; }
tries=0
while [ "$tries" -lt 120 ]; do
    if failed; then break; fi
    if grep -Fq -- "${REFERENCE_READY:-Page loaded file:///android_asset/index.html}" console.log; then
        sleep 1
        if ! failed && [ "$(adb shell pidof "$pkg")" = "$pid" ] &&
            adb shell dumpsys activity activities | grep -E 'topResumedActivity|mResumedActivity' | grep -Fq "$pkg/.MainActivity"; then
            adb exec-out screencap -p >capture.png
            cat console.log
            exit 0
        fi
        break
    fi
    tries=$((tries + 1))
    sleep 1
done
cat console.log >&2
echo "WebView did not reach the requested marker" >&2
exit 1
