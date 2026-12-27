#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
for target in wasm32-unknown-unknown aarch64-apple-ios aarch64-linux-android x86_64-pc-windows-msvc x86_64-unknown-linux-musl
do
    echo "Checking $target"
    cargo check --locked --lib --features nsh --target "$target"
done
