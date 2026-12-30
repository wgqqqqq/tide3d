import {
  DataTexture,
  Mesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  Vector3,
} from '@tide3d/three';
import { disposeAll } from './resource.js';

// Rasterize only on changes. The same sRGB bitmap travels through the ordinary
// Three material path on WebGPU and QuickJS, without Canvas2D or a DOM.
const digits = [0x7b6f, 0x2c97, 0x73e7, 0x73cf, 0x5bc9, 0x79cf, 0x79ef, 0x7249, 0x7bef, 0x7bcf];
function badge(values) {
  const labels = values.map((v) => String(v).padStart(2, '0'));
  const w = 74 + Math.max(...labels.map((l) => l.length)) * 28,
    h = labels.length * 58;
  const data = new Uint8Array(w * h * 4);
  const pixel = (x, y, color) => {
    const i = (y * w + x) * 4;
    data[i] = color >> 16;
    data[i + 1] = color >> 8;
    data[i + 2] = color;
    data[i + 3] = 255;
  };
  labels.forEach((label, row) => {
    const top = 58 * row;
    for (let y = 0; y < 50; y++)
      for (let x = 0; x < w; x++) {
        const corner = Math.hypot(Math.max(0, 12 - x, x - w + 13), Math.max(0, 12 - y, y - 37));
        if (corner > 12) continue;
        let color = corner > 10 || x < 2 || x >= w - 2 || y < 2 || y >= 48 ? 0x477696 : 0x09223f;
        if (x >= 55 && x < 57 && y > 11 && y < 38) color = 0x345271;
        const dx = x - 28,
          dy = y - 25;
        if (Math.abs(dx) + 0.82 * Math.abs(dy) < 15) {
          color = dy < 0 ? (dx < 0 ? 0xfff2ac : 0xffce44) : dx < 0 ? 0xffb11c : 0xeb7720;
          if (Math.abs(dx) + 0.67 * Math.abs(dy) < 7) color = 0xffde52;
        }
        pixel(x, top + y, color);
      }
    for (let k = 0; k < label.length; k++) {
      for (let y = 0; y < 30; y++)
        for (let x = 0; x < 18; x++) {
          const bit = 14 - Math.floor(y / 6) * 3 - Math.floor(x / 6);
          if (digits[label[k]] & (1 << bit))
            pixel(w - 8 - (label.length - k) * 28 + x, top + 10 + y, 0xf5fdff);
        }
    }
  });
  return { data, width: w, height: h };
}

export class Hud {
  #values = new Map();
  #dirty = false;
  #mesh;
  #disposed = false;

  set(key, value) {
    if (this.#disposed) throw Error('HUD disposed');
    if (typeof key !== 'string' || !key || !Number.isSafeInteger(value) || value < 0)
      throw new RangeError('HUD counters require a key and non-negative integer');
    // Three constructors generate UUIDs. Allocate on first set() so an
    // extra render between ticks does not consume the game's random stream.
    if (!this.#mesh) {
      const map = new DataTexture();
      map.flipY = true;
      this.#mesh = new Mesh(
        new PlaneGeometry(),
        new MeshBasicMaterial({
          map,
          fog: false,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      this.#mesh.matrixAutoUpdate = false;
    }
    if (this.#values.get(key) !== value) this.#dirty = true;
    this.#values.set(key, value);
  }

  dispose() {
    this.#disposed = true;
    const mesh = this.#mesh;
    this.#mesh = undefined;
    this.#values.clear();
    if (mesh) disposeAll([mesh.material.map, mesh.material, mesh.geometry], 'HUD cleanup failed');
  }

  snapshot() {
    return Object.fromEntries(this.#values);
  }

  overlay(scene, camera) {
    const mesh = this.#mesh;
    if (!mesh) return;
    if (this.#dirty) {
      mesh.material.map.image = badge([...this.#values.values()]);
      mesh.material.map.needsUpdate = true;
      this.#dirty = false;
    }
    const { width, height } = mesh.material.map.image;
    scene.updateWorldMatrix(true, false);
    camera.updateWorldMatrix(true, false);
    const top = new Vector3(-1, 1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const end = new Vector3(1, -1, -0.98).applyMatrix4(camera.projectionMatrixInverse);
    const unit = Math.min(
      (top.y - end.y) / Math.max(580, height + 32),
      (end.x - top.x) / Math.max(480, width + 32),
    );
    const local = new Matrix4()
      .makeScale(unit * width, unit * height, 1)
      .setPosition(top.x + unit * (20 + width / 2), top.y - unit * (20 + height / 2), top.z);
    mesh.layers.mask = camera.layers.mask;
    mesh.matrix.copy(scene.matrixWorld).invert().multiply(camera.matrixWorld).multiply(local);
    mesh.matrixWorldNeedsUpdate = true;
    scene.add(mesh);
    return mesh;
  }
}
