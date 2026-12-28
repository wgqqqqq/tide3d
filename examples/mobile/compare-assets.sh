#!/bin/sh
# Shared staging step for simulator bundles and local device builds.
set -eu
assets=$1
mkdir -p "$assets"
for name in instancing_scatter performance_renderbundle lights_dynamic Flower; do
    glb="target/compare/$name.glb"
    [ -f "$glb" ] || { echo "Prepare $glb with cargo tide bench examples first" >&2; exit 1; }
    cp "$glb" "$assets/"
done
# Never include the benchmark geometry implicitly in a subsequent smaller build.
rm -f "$assets/sponza.glb" "$assets/credits_license.txt"
if [ "${TIDE_COMPLEX:-0}" = 1 ]; then
    [ -s target/architecture/scene.glb ] || { echo "Prepare Intel Sponza with python3 tools/architecture.py" >&2; exit 1; }
    cp target/architecture/credits_license.txt "$assets/"
    cp target/architecture/scene.glb "$assets/sponza.glb"
fi
