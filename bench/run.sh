#!/bin/sh
# Usage from the repository root: sh bench/run.sh /path/to/three.js
set -eu
three=${1:?Pass the path to a local three.js checkout}
three=$(cd "$three" && pwd)
cd "$(dirname "$0")/.."
cargo_bin=${CARGO:-cargo}
if [ -z "${CARGO:-}" ] && command -v rustup >/dev/null; then
    cargo_bin=$(rustup which cargo)
    export PATH="$(dirname "$cargo_bin"):$PATH"
fi
"$cargo_bin" build --release --locked --manifest-path bench/Cargo.toml --target-dir target/bench
"$cargo_bin" build --release --locked --example frame_bench --target-dir target
mkdir -p target/results
node bench/run.mjs "$three" target/bench/release/tide3d-transform-bench target/results/transforms.json
target/release/examples/frame_bench > target/results/frames.json
cat target/results/frames.json
node bench/report.mjs target/results
echo "Open target/results/report.html for the offline charts."
