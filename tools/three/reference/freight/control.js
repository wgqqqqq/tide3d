// Minimal upstream host for the exact game, not an SDK dependency.
// Rapier handles the skiff's continuous sweep. Independent JS handles traffic.
import * as T from 'three';
import { Ball, Cuboid } from '@dimforge/rapier3d-compat';
import { bright, blur, composite } from '../../../../packages/engine/bloom-glsl.js';
export { Traffic as MirroredCircuit } from '../vanilla-traffic.js';
// The independent host always implements these systems. Accept the game's selectors.
export const levels = 'levels', physics = 'physics';
const rot = { x: 0, y: 0, z: 0, w: 1 },
  zero = { x: 0, y: 0, z: 0 };
class Channel {
  attach(object, { size: [w, h, d] }) {
    const shape = new Cuboid(w / 2, h / 2, d / 2);
    this.barrier = { object, shape };
    return {
      destroy: () => {
        this.barrier = null;
      },
    };
  }
  sweepSphere(point, radius, direction, { maxDistance }) {
    if (!this.barrier) return null;
    const { object, shape } = this.barrier;
    const hit = new Ball(radius).castShape(
      new T.Vector3(...point),
      rot,
      new T.Vector3(...direction),
      shape,
      object.position,
      rot,
      zero,
      0,
      maxDistance,
      true,
    );
    return hit && { distance: hit.time_of_impact };
  }
}
export function streamCells(size, radius, create, release) {
  const live = new Map(),
    stats = { live: 0, loaded: 0, retired: 0 };
  let cx, cz;
  return {
    stats,
    update(x, z) {
      const ix = Math.floor(x / size),
        iz = Math.floor(z / size);
      if (ix === cx && iz === cz) return;
      cx = ix;
      cz = iz;
      const keys = new Set();
      for (let j = cz - radius; j <= cz + radius; j++)
        for (let i = cx - radius; i <= cx + radius; i++) {
          const key = i + ',' + j;
          keys.add(key);
          if (!live.has(key)) {
            live.set(key, create(i, j));
            stats.loaded++;
          }
        }
      for (const [k, v] of live)
        if (!keys.has(k)) {
          release(v);
          live.delete(k);
          stats.retired++;
        }
      stats.live = live.size;
    },
  };
}
export class Game {
  physics = new Channel();
  tick = 0;
  saved = {};
  slots = new Map();
  constructor({ scene, camera, renderer, keys, saveKey }) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.key = 'independent.' + saveKey;
    const controls = {
      ArrowLeft: 'left',
      ArrowRight: 'right',
      ArrowUp: 'up',
      ArrowDown: 'down',
      KeyR: 'restart',
      KeyE: 'interact',
      ...keys,
    };
    const held = new Set(),
      edges = [],
      listeners = new Map(),
      levels = new Map();
    addEventListener('keydown', (e) => {
      const key = controls[e.code];
      if (!key || e.repeat) return;
      e.preventDefault();
      if (!held.has(key)) edges.push(key);
      held.add(key);
    });
    addEventListener('keyup', (e) => held.delete(controls[e.code]));
    addEventListener('blur', () => {
      held.clear();
      edges.length = 0;
    });
    this.flush = () => {
      for (const key of edges) listeners.get(key)?.();
      edges.length = 0;
    };
    this.input = {
      on: (key, fn) => listeners.set(key, fn),
      axis() {
        const x = held.has('right') - held.has('left'),
          y = held.has('down') - held.has('up');
        return x && y ? [x * Math.SQRT1_2, y * Math.SQRT1_2] : [x, y];
      },
    };
    this.levels = {
      add: (k, fn) => levels.set(k, fn),
      go: (k) =>
        levels.get(k)({
          persist: (id, slot) => {
            this.slots.set(id, slot);
            if (this.saved[id]) slot.restore(this.saved[id]);
          },
          own: (item) => item,
          onTick: (fn) => (this.update = fn),
        }),
    };
  }
  load() {
    this.saved = JSON.parse(localStorage.getItem(this.key) || '{}');
  }
  save() {
    localStorage.setItem(
      this.key,
      JSON.stringify(Object.fromEntries(Array.from(this.slots, ([k, s]) => [k, s.save()]))),
    );
  }
  step() {
    this.flush();
    this.update({ tick: ++this.tick, delta: 1 / 60 });
  }
  render() {
    this.postProcess.render(this.renderer, this.scene, this.camera);
  }
  start() {
    let previous,
      acc = 0;
    this.renderer.setAnimationLoop((ms) => {
      acc += previous === undefined ? 0 : Math.min(6, (ms - previous) * 0.06);
      previous = ms;
      while (acc >= 1) {
        this.step();
        acc--;
      }
      this.render();
    });
  }
}

// Use identical shader text, MSAA, pass order, thresholds and render-target sizes.
export class Bloom {
  constructor({ threshold, strength, samples, radius }) {
    this.radius = radius;
    this.size = new T.Vector2();
    const target = (depthBuffer) =>
      new T.WebGLRenderTarget(1, 1, { depthBuffer, type: T.HalfFloatType });
    this.full = target(true);
    this.full.samples = samples;
    this.a = target(false);
    this.b = target(false);
    this.dx = new T.Vector2();
    this.dy = new T.Vector2();
    this.stride = new T.Vector2();
    const geometry = new T.PlaneGeometry(2, 2);
    const make = (fragment, values) => {
      const s = new T.Scene();
      const m = new T.Mesh(
        geometry,
        new T.ShaderMaterial({
          uniforms: Object.fromEntries(
            Object.entries(values).map(([name, value]) => [name, { value }]),
          ),
          vertexShader:
            'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
          fragmentShader: 'varying vec2 vUv;uniform sampler2D imageMap;\n' + fragment,
          depthTest: false,
          depthWrite: false,
        }),
      );
      m.frustumCulled = false;
      s.add(m);
      return s;
    };
    this.extract = make(bright, { imageMap: this.full.texture, strideUv: this.stride, threshold });
    this.horizontal = make(blur, { imageMap: this.a.texture, axis: this.dx, sigma: 1 });
    this.vertical = make(blur, { imageMap: this.b.texture, axis: this.dy, sigma: 1 });
    this.overlayRoot = make(composite, {
      imageMap: this.full.texture,
      bloomMap: this.a.texture,
      strength,
      displayExposure: 1,
    });
  }
  render(r, scene, camera) {
    const { x: w, y: h } = r.getDrawingBufferSize(this.size);
    const { a, b, full, horizontal, vertical } = this;
    full.setSize(w, h);
    a.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    b.setSize(a.width, a.height);
    this.stride.set(0.25 / a.width, 0.25 / a.height);
    this.dx.set(1 / a.width, 0);
    this.dy.set(0, 1 / a.height);
    const sigma = Math.min(10, (this.radius * a.height) / 100);
    horizontal.children[0].material.uniforms.sigma.value =
      vertical.children[0].material.uniforms.sigma.value = sigma;
    r.setRenderTarget(full);
    r.render(scene, camera);
    r.setRenderTarget(a);
    r.render(this.extract, camera);
    r.setRenderTarget(b);
    r.render(horizontal, camera);
    r.setRenderTarget(a);
    r.render(vertical, camera);
    r.setRenderTarget(null);
    r.render(this.overlayRoot, camera);
  }
  dispose() {
    for (const t of [this.full, this.a, this.b]) t.dispose();
  }
}
