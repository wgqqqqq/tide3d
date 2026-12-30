// QuickJS has no Worker or Wasm decoder. Expand embedded Draco primitives
// with the upstream JS/Wasm pair at pack time. Retain all other GLB chunks,
// material indices, skins, timestamps, normalization and accessor definitions.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { runInThisContext } from 'node:vm';

const extension = 'KHR_draco_mesh_compression';
const types = new Map([
  [5120, ['DT_INT8', 1]],
  [5121, ['DT_UINT8', 1]],
  [5122, ['DT_INT16', 2]],
  [5123, ['DT_UINT16', 2]],
  [5125, ['DT_UINT32', 4]],
  [5126, ['DT_FLOAT32', 4]],
]);
const padded = (n) => Math.ceil(n / 4) * 4;
export async function expandDraco(bytes, loadPinned) {
  const end = 20 + bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, end));
  if (!json.extensionsUsed?.includes(extension)) return bytes;
  assert.equal(json.buffers.length, 1);
  assert.equal(bytes.readUInt32LE(end + 4), 0x004e4942);
  const bin = bytes.subarray(end + 8, end + 8 + bytes.readUInt32LE(end));
  const folder = 'examples/jsm/libs/draco/gltf/';
  // Only execute the pinned r188 decoder, never a URL or script from the asset.
  const factory = runInThisContext(
    '(function(require,__dirname,module,exports){' +
      loadPinned(folder + 'draco_wasm_wrapper.js') +
      '\nreturn DracoDecoderModule;})',
  );
  const draco = await factory(
    createRequire(import.meta.url),
    import.meta.dirname,
    {},
    {},
  )({ wasmBinary: loadPinned(folder + 'draco_decoder.wasm') });
  const decoder = new draco.Decoder();
  const chunks = [bin];
  let size = bin.length;
  function append(accessor, count, channels, read) {
    assert.equal(accessor.count, count);
    assert.equal(accessor.type, channels === 1 ? 'SCALAR' : 'VEC' + channels);
    const [kind, width] = types.get(accessor.componentType);
    const length = count * width * channels;
    if (!length || size + length > 256 * 1024 * 1024)
      throw RangeError('Invalid Draco primitive size');
    const ptr = draco._malloc(length);
    try {
      assert.ok(ptr && read(ptr, length, draco[kind]), 'Invalid Draco output');
      const copy = Buffer.alloc(padded(length));
      copy.set(new Uint8Array(draco.HEAPF32.buffer, ptr, length));
      chunks.push(copy);
      accessor.byteOffset = 0;
      accessor.bufferView =
        json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: length }) - 1;
      size += copy.length;
    } finally {
      draco._free(ptr);
    }
  }
  try {
    for (const m of json.meshes)
      for (const p of m.primitives) {
        const compressed = p.extensions?.[extension];
        if (!compressed) continue;
        const { byteOffset = 0, byteLength } = json.bufferViews[compressed.bufferView];
        const slice = bin.subarray(byteOffset, byteOffset + byteLength);
        assert.equal(slice.length, byteLength);
        const mesh = new draco.Mesh();
        try {
          const status = decoder.DecodeArrayToMesh(
            new Int8Array(slice.buffer, slice.byteOffset, slice.byteLength),
            slice.length,
            mesh,
          );
          if (!status.ok()) throw Error(status.error_msg());
          for (const [name, id] of Object.entries(compressed.attributes)) {
            const attr = decoder.GetAttributeByUniqueId(mesh, id);
            append(
              json.accessors[p.attributes[name]],
              mesh.num_points(),
              attr.num_components(),
              (ptr, len, type) =>
                decoder.GetAttributeDataArrayForAllPoints(mesh, attr, type, len, ptr),
            );
          }
          if (p.indices != null) {
            const acc = json.accessors[p.indices];
            if (acc.componentType === 5121) acc.componentType = 5123;
            assert.ok(acc.componentType === 5123 || acc.componentType === 5125);
            append(acc, mesh.num_faces() * 3, 1, (ptr, len) =>
              acc.componentType === 5123
                ? decoder.GetTrianglesUInt16Array(mesh, len, ptr)
                : decoder.GetTrianglesUInt32Array(mesh, len, ptr),
            );
          }
          delete p.extensions[extension];
        } finally {
          draco.destroy(mesh);
        }
      }
  } finally {
    draco.destroy(decoder);
  }
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    if (json[key]) json[key] = json[key].filter((x) => x !== extension);
    if (!json[key]?.length) delete json[key];
  }
  json.buffers[0].byteLength = size;
  const desc = Buffer.from(JSON.stringify(json));
  const header = Buffer.alloc(28 + padded(desc.length), 32);
  bytes.copy(header, 0, 0, 20);
  header.writeUInt32LE(header.length + size, 8);
  header.writeUInt32LE(padded(desc.length), 12);
  desc.copy(header, 20);
  header.writeUInt32LE(size, header.length - 8);
  header.writeUInt32LE(0x004e4942, header.length - 4);
  return Buffer.concat([header, ...chunks, bytes.subarray(end + 8 + bin.length)]);
}
