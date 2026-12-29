#!/bin/bash
# Build an NSH 0.11 Rust runner on Apple Silicon. Invoke from the repository root.
set -euo pipefail
root="$PWD"
app="examples/nsh-city"
cd "$root"
case "${1:-}" in
  macos) platform=macos; out="$root/target/city/mac";;
  ios) platform=ios; out="$root/target/city/ios";;
  *) echo 'Usage: bash tools/three/reference/city/apple.sh macos|ios [booted-simulator-udid]' >&2;exit 2;;
esac
node tools/three/reference/city/build.mjs
# NSH generates platform launchers, registries and feature lists for this app.
manifest="$app/.nsh/rust/rust-$platform/Cargo.toml"
if [ ! -f "$manifest" ] || [ "$app/nsh.json" -nt "$manifest" ] || [ "$app/Cargo.toml" -nt "$manifest" ];then
  nsh build "$app" --out "$root/target/city/shell"
fi
build=(cargo build --manifest-path "$manifest" --target-dir "$out" --release)
if [ "$platform" = macos ];then
  "${build[@]}"
  echo "$out/release/nsh-app-tide3d-pocket-city-rust-macos"
  exit
fi
target=aarch64-apple-ios-sim
export IPHONEOS_DEPLOYMENT_TARGET=16.0
export LIBCLANG_PATH="$(dirname "$(xcrun --find clang)")/../lib"
export BINDGEN_EXTRA_CLANG_ARGS_aarch64_apple_ios_sim="--target=arm64-apple-ios16.0-simulator -isysroot $(xcrun --sdk iphonesimulator --show-sdk-path)"
"${build[@]}" --target "$target"
bundle="$out/PocketCity.app"
mkdir -p "$bundle"
plist="$bundle/Info.plist"
cp examples/mobile/ios/Info.plist "$plist"
plutil -replace CFBundleIdentifier -string dev.tide3d.pocketcity "$plist"
plutil -replace CFBundleExecutable -string PocketCity "$plist"
plutil -replace CFBundleName -string PocketCity "$plist"
plutil -replace CFBundleDisplayName -string '掌上城市' "$plist"
plutil -replace MinimumOSVersion -string 16.0 "$plist"
cp "$out/$target/release/nsh-app-tide3d-pocket-city-rust-ios" "$bundle/PocketCity"
codesign --force --sign - "$bundle"
if [ -n "${2:-}" ];then
  xcrun simctl install "$2" "$bundle"
fi
echo "$bundle"
