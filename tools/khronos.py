#!/usr/bin/env python3
"""Verify the pinned GLBs, then run the Rust decoder regression suite."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "target" / "khronos"
MANIFEST = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
REVISION = MANIFEST["revision"]
REPO = "KhronosGroup/glTF-Sample-Assets"


def valid(path, sample):
    return (
        path.is_file()
        and path.stat().st_size == sample["bytes"]
        and hashlib.sha256(path.read_bytes()).hexdigest() == sample["sha256"]
    )


def fetch(sample, offline):
    name = sample["name"]
    dest = CACHE / f"{name}.glb"
    if valid(dest, sample):
        return
    if offline:
        raise RuntimeError(f"Missing or corrupt {dest}. Run python3 tools/khronos.py online.")
    path = f"Models/{name}/glTF-Binary/{name}.glb"
    urls = [
        f"https://raw.githubusercontent.com/{REPO}/{REVISION}/{path}",
        f"https://api.github.com/repos/{REPO}/contents/{path}?ref={REVISION}",
    ]
    print(f"Fetching {name}", file=sys.stderr)
    with TemporaryDirectory(dir=CACHE) as folder:
        temp = Path(folder) / dest.name
        for url in urls:
            request = [
                "curl", "--fail", "--silent", "--show-error", "--location",
                "--proto", "=https", "--retry", "2", "--max-time", "45",
                "--max-filesize", str(sample["bytes"]),
                "--header", "Accept: application/vnd.github.raw+json",
                "--output", str(temp), url,
            ]
            if subprocess.run(request).returncode == 0 and valid(temp, sample):
                temp.replace(dest)
                return
    raise RuntimeError(f"Download or SHA-256 check failed for {name} at {REVISION}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="No downloads, including Cargo")
    parser.add_argument("--fetch-only", action="store_true", help="Only populate or verify the cache")
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lambda item: fetch(item, args.offline), MANIFEST["samples"]))
    if args.fetch_only:
        return 0
    command = ["cargo", "run", "--locked", "--quiet", "-p", "tide3d-gltf", "--example", "khronos"]
    if args.offline:
        command.append("--offline")
    return subprocess.run(command, cwd=ROOT).returncode


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, RuntimeError) as error:
        sys.exit(str(error))
