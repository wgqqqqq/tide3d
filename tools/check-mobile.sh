#!/bin/sh
# This checks the native entry points as well as CPU-only gesture tests.
set -eu
cd "$(dirname "$0")/.."
cargo_bin=${CARGO:-cargo}
if [ -z "${CARGO:-}" ] && command -v rustup >/dev/null; then
    cargo_bin=$(rustup which cargo)
fi
"$cargo_bin" test --locked -p tide3d-mobile --lib
for target in aarch64-apple-ios aarch64-apple-ios-sim aarch64-linux-android; do
    "$cargo_bin" check --locked -p tide3d-mobile --target "$target" --lib
    "$cargo_bin" check --locked -p tide3d-mobile --target "$target" --lib --features mission
    "$cargo_bin" check --locked -p tide3d-mobile --target "$target" --lib --features expedition
    "$cargo_bin" check --locked -p tide3d-mobile --target "$target" --lib --features aurora
done
