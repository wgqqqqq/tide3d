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
"$cargo_bin" build --release --locked --example frame_bench --example cull_check --target-dir target
mkdir -p target/results
node bench/run.mjs "$three" target/bench/release/tide3d-transform-bench target/results/transforms.json
target/release/examples/frame_bench > target/results/frames.json
target/release/examples/cull_check > target/results/cull.json
target/release/examples/cull_check --large > target/results/cull-large.json
cat target/results/frames.json target/results/cull.json target/results/cull-large.json
node bench/report.mjs target/results
echo "Open target/results/report.html for the offline charts."
