#!/bin/sh
# Build a self-contained static directory suitable for a localhost or HTTPS host.
set -eu
cd "$(dirname "$0")/.."
version=0.2.130
bindgen=${WASM_BINDGEN:-wasm-bindgen}
if [ -z "${WASM_BINDGEN:-}" ] && [ -x target/tools/wasm-bindgen ]; then
    bindgen=target/tools/wasm-bindgen
fi
if [ "$("$bindgen" --version 2>/dev/null || true)" != "wasm-bindgen $version" ]; then
    echo "Install matching tooling with cargo install wasm-bindgen-cli --version $version --locked" >&2
    exit 1
fi
cargo_bin=${CARGO:-cargo}
if [ -z "${CARGO:-}" ] && command -v rustup >/dev/null; then
    cargo_bin=$(rustup which cargo)
fi
"$cargo_bin" build -p tide3d-web --target wasm32-unknown-unknown --locked --release --target-dir target
mkdir -p target/web
"$bindgen" --target web --no-typescript --out-name tide3d --out-dir target/web \
    target/wasm32-unknown-unknown/release/tide3d_web.wasm
cp examples/web/index.html examples/web/island.css examples/web/island.js target/web/
cp examples/web/reef.html examples/web/reef.css examples/web/reef.js examples/data/reef.glb target/web/
echo "Serve with python3 -m http.server 8040 --bind 127.0.0.1 --directory target/web"
