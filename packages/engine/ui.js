// Small, platform-independent pixel font. The seven bits in each column
// run from top to bottom. Unsupported characters use an explicit '?'.
import {
  DataTexture,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
} from '@tide3d/three';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 /-:+.!?';
const columns = [
  '7e0909097e',
  '7f49494936',
  '3e41414122',
  '7f4141221c',
  '7f49494941',
  '7f09090901',
  '3e41495172',
  '7f0808087f',
  '00417f4100',
  '2040413f01',
  '7f08142241',
  '7f40404040',
  '7f020c027f',
  '7f0408107f',
  '3e4141413e',
  '7f09090906',
  '3e4151215e',
  '7f09192946',
  '2649494932',
  '01017f0101',
  '3f4040403f',
  '1f2040201f',
  '7f2018207f',
  '6314081463',
  '0304780403',
  '6151494543',
  '3e5149453e',
  '00427f4000',
  '4261514946',
  '2241494936',
  '1814127f10',
  '2745454539',
  '3e49494932',
  '0161110907',
  '3649494936',
  '264949493e',
  '0000000000',
  '2010080402',
  '0808080808',
  '0000360000',
  '08083e0808',
  '0000606000',
  '00005f0000',
  '0201510906',
].map((code) => code.match(/../g).map((byte) => parseInt(byte, 16)));
const anchors = ['top-left', 'top-right', 'bottom', 'center'];
function draw(text, color, progress) {
  const width = 32 + text.length * 18,
    height = progress == null ? 41 : 51;
  const data = new Uint8Array(width * height * 4);
  function dot(x, y, c) {
    const i = 4 * (y * width + x);
    data[i] = c >> 16;
    data[i + 1] = c >> 8;
    data[i + 2] = c;
    data[i + 3] = 255;
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const dx = Math.min(x, width - 1 - x),
        dy = Math.min(y, height - 1 - y);
      if (dx + dy < 8) continue;
      let c = dx + dy < 10 || Math.min(dx, dy) < 2 ? 0x417590 : 0x082238;
      if (progress != null && y >= 36 && y < 41 && dx >= 16)
        c = x - 16 < (width - 32) * progress ? color : 0x32506b;
      dot(x, y, c);
    }
  for (let i = 0; i < text.length; i++) {
    const bits = columns[alphabet.indexOf(text[i])] ?? columns.at(-1);
    for (let x = 0; x < 15; x++)
      for (let y = 0; y < 21; y++)
        if (bits[Math.floor(x / 3)] & (1 << Math.floor(y / 3))) dot(17 + i * 18 + x, 10 + y, color);
  }
  return { data, width, height };
}

export class GameUI {
  #labels = new Map();
  label(id, text, { anchor = 'top-left', color = 0xf7fbff, progress } = {}) {
    if (
      typeof id !== 'string' ||
      !id ||
      typeof text !== 'string' ||
      !text.length ||
      text.length > 64 ||
      !anchors.includes(anchor) ||
      !Number.isInteger(color) ||
      color < 0 ||
      color > 0xffffff ||
      (progress !== undefined && (!Number.isFinite(progress) || progress < 0 || progress > 1))
    )
      throw TypeError(
        'Expected a label (1–64 characters), anchor, RGB color and optional 0–1 progress',
      );
    text = text.toUpperCase();
    let row = this.#labels.get(id);
    if (
      row?.text === text &&
      row.anchor === anchor &&
      row.color === color &&
      row.progress === progress
    )
      return;
    if (!row) {
      const mesh = new Mesh(
        new PlaneGeometry(),
        new MeshBasicMaterial({
          fog: false,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 10000;
      row = { mesh };
      this.#labels.set(id, row);
    }
    const image = draw(text, color, progress);
    const mat = row.mesh.material;
    if (mat.map?.image.width !== image.width || mat.map.image.height !== image.height) {
      mat.map?.dispose();
      mat.map = new DataTexture();
      mat.map.flipY = true;
      mat.map.colorSpace = SRGBColorSpace;
    }
    mat.map.image = image;
    mat.map.needsUpdate = true;
    Object.assign(row, { text, anchor, color, progress });
  }
  remove(id) {
    const row = this.#labels.get(id);
    if (!row) return;
    row.mesh.removeFromParent();
    row.mesh.material.map.dispose();
    row.mesh.material.dispose();
    row.mesh.geometry.dispose();
    this.#labels.delete(id);
  }
  clear() {
    for (const key of this.#labels.keys()) this.remove(key);
  }
  snapshot() {
    return Object.fromEntries([...this.#labels].map(([id, row]) => [id, row.text]));
  }
  overlay(scene, camera) {
    if (!this.#labels.size) return;
    camera.updateWorldMatrix(true, false);
    scene.updateWorldMatrix(true, false);
    const a = new Vector3(-1, 1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const b = new Vector3(1, -1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const view = new Matrix4().copy(scene.matrixWorld).invert().multiply(camera.matrixWorld);
    const offsets = new Map();
    const attached = [];
    for (const { anchor, mesh } of this.#labels.values()) {
      const { width: w, height: h } = mesh.material.map.image;
      const side = anchor.startsWith('top');
      const u = Math.min((a.y - b.y) / 660, (b.x - a.x) / Math.max(560, (w + 48) * (side ? 2 : 1)));
      const offset = offsets.get(anchor) ?? 0;
      const x = side
        ? anchor === 'top-left'
          ? a.x + (24 + w / 2) * u
          : b.x - (24 + w / 2) * u
        : (a.x + b.x) / 2;
      const y =
        anchor === 'center'
          ? (a.y + b.y) / 2 - offset * u
          : anchor === 'bottom'
            ? b.y + (26 + h / 2 + offset) * u
            : a.y - (22 + h / 2 + offset) * u;
      offsets.set(anchor, offset + h + 7);
      mesh.layers.mask = camera.layers.mask;
      mesh.matrix
        .makeScale(w * u, h * u, 1)
        .setPosition(x, y, a.z)
        .premultiply(view);
      mesh.matrixWorldNeedsUpdate = true;
      scene.add(mesh);
      attached.push(mesh);
    }
    return () => {
      for (const mesh of attached) mesh.removeFromParent();
    };
  }
}
