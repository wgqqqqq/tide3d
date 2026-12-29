import * as T from '@tide3d/three';

// One tiled sheet of stamped diamond plate. A single linear texture carries
// both roughness (green) and metalness (blue), as in glTF metallic-roughness.
export function forgeMaps() {
  const size = 256;
  const normals = new Uint8Array(size * size * 4);
  const factors = new Uint8Array(normals.length);
  const ridge = (x: number, y: number) => {
    const u = (x / size) * 8;
    const v = (y / size) * 8;
    const a = Math.abs(u - Math.round(u));
    const b = Math.abs(v - Math.round(v));
    const t = Math.min(1, Math.max(0, (0.45 - a - b) * 7));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const raised = ridge(x, y);
      const dx = 1.35 * (ridge(x - 1, y) - ridge(x + 1, y));
      const dy = 1.35 * (ridge(x, y - 1) - ridge(x, y + 1));
      const scale = 127 / Math.hypot(dx, dy, 1);
      normals.set([128 + dx * scale, 128 + dy * scale, 128 + scale, 255], i);
      factors.set([255, 240 - 154 * raised, 35 + 220 * raised, 255], i);
    }
  }
  const tile = (bytes: Uint8Array) => {
    const texture = new T.DataTexture(bytes, size, size);
    texture.wrapS = texture.wrapT = T.RepeatWrapping;
    texture.magFilter = texture.minFilter = T.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  };
  const orm = tile(factors);
  return { roughnessMap: orm, metalnessMap: orm, normalMap: tile(normals) };
}
