#!/bin/sh
# Backwards-compatible entry point. The Rust runner also works without a shell.
set -eu
cd "$(dirname "$0")/.."
exec "${CARGO:-cargo}" tide build web
