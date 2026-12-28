"""Prepare a local, geometry-only GLB from Intel's Sponza Base Scene.

See docs/architecture.md for credits, license, and the exact omissions.
Requires Python 3 and curl. No archive paths are extracted onto disk.
"""
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import zlib


OUT = Path(__file__).resolve().parents[1] / "target" / "architecture"
URL = "https://cdrdv2.intel.com/v1/dl/getContent/830833"
SIZE = 98_753_377
SHA256 = "5640b6f45407c9944fdbd416b037d3dbd22032179a549e132c0981225ee68a20"


def fetch():
    """Only the license and glTF pair precede the first .max file."""
    cache = OUT / "sponza.prefix"
    if not cache.exists():
        part = cache.with_suffix(".part")
        subprocess.run([
            "curl", "-fSL", "--retry", "3", "--range", f"0-{SIZE - 1}",
            "--max-filesize", str(SIZE), URL, "-o", str(part),
        ], check=True)
        if hashlib.sha256(part.read_bytes()).hexdigest() != SHA256:
            raise ValueError("Unexpected Intel archive revision or incomplete transfer")
        part.replace(cache)
    data = cache.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError(f"Remove invalid cached file {cache} and retry")
    return data


def unpack(data, offset, expected):
    # The complete ZIP central directory follows gigabytes of texture and DCC
    # data. Read a verified local file header from this pinned prefix instead.
    signature, _, flags, method, _, _, crc, size, length, n, extra = struct.unpack_from(
        "<4s5H3I2H", data, offset
    )
    start = offset + 30
    name = data[start:start + n].decode("ascii")
    if (signature, flags, method, name) != (b"PK\x03\x04", 0, 8, "main_sponza/" + expected):
        raise ValueError(f"Unexpected ZIP header for {expected}")
    start += n + extra
    payload = zlib.decompress(data[start:start + size], -15)
    if len(payload) != length or zlib.crc32(payload) != crc:
        raise ValueError(f"Invalid ZIP payload for {expected}")
    return payload


def material(name):
    # Opaque visualization palette in linear RGB, unrelated to source textures.
    colors = {
        "metal": [0.065, 0.09, 0.10], "glass": [0.095, 0.18, 0.23],
        "light": [1., 0.77, 0.43], "wood": [0.19, 0.073, 0.025],
        "window": [0.15, 0.10, 0.067], "roof": [0.47, 0.13, 0.07],
        "floor": [0.39, 0.31, 0.23], "brick": [0.49, 0.38, 0.28],
        "ceiling": [0.72, 0.64, 0.51], "stone_trims": [0.74, 0.62, 0.47],
    }
    color = next((v for k, v in colors.items() if name.startswith(k)), [0.60, 0.50, 0.39])
    return {"name": name, "pbrMetallicRoughness": {
        "baseColorFactor": color + [1.], "metallicFactor": 0., "roughnessFactor": 0.83,
    }}


def prepare(doc, blob):
    # Views 0 and 1 are exactly the index, position and normal streams in
    # revision 003. Keep their bytes and accessor offsets intact.
    doc["bufferViews"] = doc["bufferViews"][:2]
    view = doc["bufferViews"][1]
    binary = memoryview(blob)[:view["byteOffset"] + view["byteLength"]]
    doc["buffers"] = [{"byteLength": len(binary)}]
    for key in ("images", "textures", "samplers", "extensions", "extensionsUsed"):
        del doc[key]
    doc["materials"] = [material(m["name"]) for m in doc["materials"]]
    for node in doc["nodes"]:
        node.pop("extensions", None)
    old = doc["accessors"]
    doc["accessors"] = []

    def keep(i):
        if old[i]["bufferView"] not in (0, 1):
            raise ValueError("Unexpected geometry stream")
        doc["accessors"].append(old[i])
        return len(doc["accessors"]) - 1

    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            p["attributes"] = {k: keep(p["attributes"][k]) for k in ("POSITION", "NORMAL")}
            p["indices"] = keep(p["indices"])

    # The runtime loader emits primitives in node order.
    primitives = [p for n in doc["nodes"] if "mesh" in n
                  for p in doc["meshes"][n["mesh"]]["primitives"]]
    vertices = sum(doc["accessors"][p["attributes"]["POSITION"]]["count"] for p in primitives)
    triangles = [doc["accessors"][p["indices"]]["count"] // 3 for p in primitives]
    cameras = [
        {**n, **doc["cameras"][n["camera"]]["perspective"]}
        for n in doc["nodes"] if "camera" in n
    ]
    metadata = {"vertices": vertices, "triangles": triangles, "cameras": cameras}
    (OUT / "scene.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    doc["asset"]["copyright"] = "Intel Sample Library, Sponza 2022. See credits_license.txt."
    raw = json.dumps(doc, separators=(",", ":")).encode()
    raw += b" " * (-len(raw) % 4)
    with (OUT / "scene.glb").open("wb") as file:
        file.write(struct.pack("<4sIII4s", b"glTF", 2, 28 + len(raw) + len(binary), len(raw), b"JSON"))
        file.write(raw)
        file.write(struct.pack("<I4s", len(binary), b"BIN\x00"))
        file.write(binary)
    print(f"Intel Sponza 003: {vertices:,} vertices, {sum(triangles):,} triangles, "
          f"{len(primitives)} primitives. Local output in {OUT}")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    source = fetch()
    (OUT / "credits_license.txt").write_bytes(unpack(source, 42, "credits_license.txt"))
    prepare(json.loads(unpack(source, 98_707_637, "NewSponza_Main_glTF_003.gltf")),
            unpack(source, 5282, "NewSponza_Main_glTF_003.bin"))
