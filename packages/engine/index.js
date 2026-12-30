import {
  DataTexture,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  TideRenderer,
  Vector3,
} from '@tide3d/three';
import { Progress, copyState } from './progress.js';
import { Actors, GameAssets } from './gameplay.js';
import { loadScene } from './scene-asset.js';
import { Levels, levelTransition, physicsReady } from './levels.js';
import { Models } from './models.js';
import { PhysicsBridge } from './physics.js';
import { GameAudio } from './audio.js';
import { GameUI } from './ui.js';
import { Input, attachControls } from './controls.js';
export { Actors, GameAssets, Levels, Models, GameAudio, GameUI };
export { AnimationPlayer } from './animation.js';
export { Goals } from './goals.js';
export { addPickup } from './pickup.js';
export { Inventory } from './inventory.js';
export * from './components.js';
export * from './stream.js';
export * from './effects.js';
export * from './network.js';
export * from './flow.js';
export * from './gpu-flow.js';
export * from './gpu-kernel.js';
export { GpuNetworkFlow } from './gpu-network.js';
export * from './district.js';
export * from './route.js';
export * from './chase.js';
export * from './traffic.js';
export * from './logistics.js';
export * from './trade.js';
export * from './settlement.js';
export * from './procedural.js';
export { NavGrid } from './navigation.js';

const hz = 60;
// Cache registration order across steps. A transition can cancel callbacks
// in either phase while a step is already using the previous order.
class StepCallbacks {
  #callbacks = new Set();
  #order;

  add(fn) {
    if (typeof fn !== 'function') throw TypeError('Expected a fixed step callback');
    // Each subscription has its own identity, including when the same
    // function is rebound during a transition or installed by two scopes.
    const callback = (step) => fn(step);
    this.#callbacks.add(callback);
    this.#order = undefined;
    return () => {
      if (this.#callbacks.delete(callback)) this.#order = undefined;
    };
  }

  order() {
    return (this.#order ??= [...this.#callbacks]);
  }

  run(tick, order = this.order()) {
    for (const callback of order) {
      if (order !== this.#order && !this.#callbacks.has(callback)) continue;
      callback({ tick, delta: 1 / hz });
    }
  }
}

// Native targets fill the whole surface, independent of the JS canvas size.
// Expand the short view axis in clip space and preserve the authored camera.
function present(game) {
  const { __tideHost: host, innerWidth: w, innerHeight: h } = globalThis;
  if (!(host?.native || host?.fullSurface) || !(w > 0 && h > 0)) return game.render();
  const { projectionMatrix: projection, projectionMatrixInverse: inverse } = game.camera;
  const aspect = projection.elements[5] / projection.elements[0];
  const scale = w / h / aspect;
  if (!(scale > 0) || Math.abs(scale - 1) < 1e-7) return game.render();
  const original = projection.clone(),
    originalInverse = inverse.clone();
  projection.premultiply(new Matrix4().makeScale(Math.min(1, 1 / scale), Math.min(1, scale), 1));
  inverse.copy(projection).invert();
  try {
    game.render();
  } finally {
    projection.copy(original);
    inverse.copy(originalInverse);
  }
}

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

class Hud {
  #values = new Map();
  #dirty = false;
  #mesh;

  set(key, value) {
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

// This is the query mirror only. It never drives rendering or advances physics.
// Compare the Float32 values actually sent to Rust, not Three's doubles.
class SceneMirror {
  #rows = new Map();

  read(game, simulation) {
    const rows = new Map(),
      offsets = new Map();
    const changes = { added: [], updated: [], removed: [] };
    game.scene.traverse((object) => {
      if (object.matrixAutoUpdate) object.updateMatrix();
      const id = game.id(object);
      if (id > 0xffffff) throw new RangeError('TIDE_SCENE_ID: exhausted 24-bit IDs');
      const parent = object === game.scene ? 0 : game.id(object.parent);
      const visible = Number(object.visible);
      const local = object.matrix.elements;
      let row = this.#rows.get(id);
      if (
        !row ||
        row[2] !== parent ||
        row[3] !== visible ||
        local.some((value, i) => Math.fround(value) !== row[4 + i])
      ) {
        (row ? changes.updated : changes.added).push(id);
        row = new Float32Array([1, id, parent, visible, ...local]);
      }
      rows.set(id, row);
    });
    for (const id of this.#rows.keys()) if (!rows.has(id)) changes.removed.push(id);
    const upserts = changes.added.length + changes.updated.length;
    const removals = changes.removed.length;
    const batch = new Float32Array(2 + 20 * (upserts + removals));
    batch.set([1, game.tick]);
    let cursor = 2;
    for (const group of [changes.added, changes.updated]) {
      for (const id of group) {
        batch.set(rows.get(id), cursor);
        cursor += 20;
      }
    }
    for (const id of changes.removed) {
      batch[cursor] = 2;
      batch[cursor + 1] = id;
      cursor += 20;
    }

    // Only advance the diff baseline after Rust accepts the entire edit batch.
    simulation.syncScene(batch);
    this.#rows = rows;
    const data = simulation.sceneSnapshot();
    if (
      !(data instanceof Float32Array) ||
      data[0] !== 1 ||
      data[1] !== game.tick ||
      data[2] !== rows.size ||
      data.length !== 3 + rows.size * 19
    )
      throw new Error('TIDE_SCENE_BATCH: mismatched query result');
    for (let i = 3; i < data.length; i += 19) {
      const id = data[i];
      if (rows.get(id)?.[2] !== data[i + 1] || offsets.has(id))
        throw new Error('TIDE_SCENE_BATCH: mismatched scene node');
      offsets.set(id, i);
    }
    return {
      sceneSync: {
        visited: rows.size,
        upserts,
        removals,
        calls: 2,
        sentBytes: batch.byteLength,
        receivedBytes: data.byteLength,
        bytes: batch.byteLength + data.byteLength,
        changes,
      },
      visible(id) {
        return data[offsets.get(id) + 2] === 1;
      },
      position(id, target = new Vector3()) {
        if (!offsets.has(id)) throw new Error('TIDE_SCENE_ID: object is outside game.scene');
        // id, parent, effective visibility, then a column-major world matrix.
        return target.fromArray(data, offsets.get(id) + 3 + 12);
      },
    };
  }
}

export class Game {
  input = new Input(this);
  hud = new Hud();
  diagnostics = [];
  events = [];
  #tick = 0;
  get tick() {
    return this.#tick;
  }
  #ids = new WeakMap();
  #nextId = 1;
  #seen = new Set();
  #physics;
  get physics() {
    return this.#physics.api;
  }
  #ticks = new StepCallbacks();
  #animation = new StepCallbacks();
  #afterPhysics = new StepCallbacks();
  #started = false;
  #runningStep = false;
  #remaining = 0;
  #detach;
  #autoSize = false;
  #controls;
  #progress;
  #simulation;
  #mirror = new SceneMirror();

  constructor({
    scene,
    camera,
    gravity = -18,
    seed = globalThis.__tideSeed ?? 0,
    renderer,
    storage = globalThis.__tideStorage,
    saveKey,
    progress,
    touch = false,
    look = false,
    keys = {},
    panelInput = false,
  }) {
    if (!scene?.isScene || !camera?.isCamera)
      throw new TypeError('Expected a Three scene and camera');
    this.scene = scene;
    this.camera = camera;
    this.seed = seed;
    this.renderer = renderer;
    this.#controls = { touch, look, panelInput, keys: { ...keys } };
    this.#physics = new PhysicsBridge({
      gravity,
      hz,
      tick: () => this.tick,
      id: (object) => this.id(object),
      diagnose: (...args) => this.diagnose(...args),
    });
    this.#progress = new Progress({ storage, saveKey, progress });
    this.assets = new GameAssets();
    this.actors = new Actors(this);
    this.levels = new Levels(this, this.#progress);
    this.models = new Models((sample) => this.#animation.add(({ delta }) => sample(delta)));
    this.audio = new GameAudio(camera);
    this.ui = new GameUI((mount) => this.input.unmount(mount));
  }

  get progress() { return this.#progress.progress; }

  loadScene(layout, files) {
    return loadScene(this.models, layout, files);
  }
  save(data) {
    this.#beforeCheckpoint('save');
    return this.#progress.save(data);
  }
  #beforeCheckpoint(operation) {
    // A transition owns a snapshot that could overwrite the incoming checkpoint.
    if (this.levels[levelTransition])
      throw Error('Call game.' + operation + '() outside a level transition');
  }
  load(snapshot) {
    this.#beforeCheckpoint('load');
    return this.#progress.load(snapshot);
  }
  loadOr(initial) {
    this.#beforeCheckpoint('loadOr');
    return this.#progress.loadOr(initial);
  }
  restart(initial) {
    this.#beforeCheckpoint('restart');
    return this.#progress.restart(initial);
  }

  find(id) {
    return this.levels.find(id);
  }
  query(tag) {
    return this.levels.query(tag);
  }

  #host() {
    if (!this.#simulation) {
      if (!globalThis.__tideHost?.createSimulation)
        throw new Error('TIDE_MISSING_SIMULATION: use a Tide3D host with createSimulation()');
      this.#simulation = globalThis.__tideHost.createSimulation();
    }
    return this.#simulation;
  }

  #queryScene() {
    this.#physics.sync();
    return this.#mirror.read(this, this.#host());
  }

  worldPosition(object, target) {
    return this.#queryScene().position(this.#ids.get(object), target);
  }

  worldPositions(objects) {
    const query = this.#queryScene();
    return objects.map((object) => query.position(this.#ids.get(object)));
  }

  id(value) {
    if (!this.#ids.has(value)) this.#ids.set(value, this.#nextId++);
    return this.#ids.get(value);
  }

  diagnose(code, objectId, evidence, suggestion, materialId) {
    const signature = [code, objectId, materialId, evidence.property].join(':');
    if (this.#seen.has(signature)) return;
    this.#seen.add(signature);
    const issue = { code, severity: 'error', tick: this.tick, objectId, evidence, suggestion };
    if (materialId !== undefined) issue.materialId = materialId;
    this.diagnostics.push(issue);
  }

  onTick(callback) {
    return this.#ticks.add(callback);
  }
  afterPhysics(callback) {
    return this.#afterPhysics.add(callback);
  }
  start() {
    if (!this.#started) {
      this.#physics.submit(this.#host(), 0);
      this.levels[physicsReady]();
      this.#materials();
      this.#started = true;
    }
    if (globalThis.__tideAgent) {
      globalThis.__tideGame = this;
      return this;
    }
    if (this.#detach) return this;
    this.audio.start();
    if (!this.renderer) {
      this.renderer = new TideRenderer({ antialias: true });
      this.renderer.shadowMap.enabled = true;
      document.body.appendChild(this.renderer.domElement);
      this.#autoSize = true;
    }
    const host = globalThis.__tideHost;
    if (host) host.game = true;
    const detachControls = attachControls(this, this.#controls);
    let resize;
    if (this.#autoSize) {
      resize = () => {
        const { innerWidth: w, innerHeight: h } = globalThis;
        const p = this.camera.projectionMatrix.elements;
        const aspect = p[5] / p[0];
        if (host?.fullSurface) {
          this.renderer.setPixelRatio(globalThis.devicePixelRatio || 1);
          this.renderer.setSize(w, h);
        } else if (host?.native) this.renderer.setSize(w, h);
        else {
          // Projection and aspect arithmetic can put an integral size a few ulps below it.
          const minimum = w > 0 && h > 0 ? 1 : 0;
          const fit = (limit, pixels) =>
            Math.floor(Math.min(limit, Math.max(minimum, pixels * (1 + 4 * Number.EPSILON))));
          this.renderer.setSize(fit(w, h * aspect), fit(h, w / aspect));
        }
        this.renderer.domElement.style.margin = 'auto';
      };
      resize();
      globalThis.addEventListener?.('resize', resize);
    }
    this.#detach = () => {
      if (resize) globalThis.removeEventListener?.('resize', resize);
      detachControls();
      if (host) host.game = false;
      this.renderer.setAnimationLoop(null);
    };
    let previous;
    this.renderer.setAnimationLoop((time) => {
      this.advance(previous === undefined ? 0 : Math.max(0, (time - previous) / 1000));
      previous = time;
      present(this);
    });
    return this;
  }

  stop() {
    this.audio.stop();
    this.#detach?.();
    this.#detach = undefined;
    this.#remaining = 0;
  }

  advance(seconds, events = []) {
    if (this.#runningStep && seconds !== 0)
      throw new Error('Call advance() with nonzero time outside callbacks');
    if (!Number.isFinite(seconds) || seconds < 0)
      throw new RangeError('Expected elapsed seconds >= 0');
    this.input.enqueue(this.tick + 1, events);
    if (!seconds) return 0;
    // Mirror tide3d_world::FixedClock, including the f32 host interval,
    // catch-up cap, and rounding residual at 50 Hz.
    this.#remaining += Math.min(Math.fround(seconds) * hz, 6);
    const count = Math.floor(this.#remaining + 1e-4);
    this.#remaining -= count;
    for (let i = 0; i < count; i++) this.step();
    return count;
  }

  step(events = []) {
    if (!this.#started || this.#runningStep)
      throw new Error('Call step() outside callbacks after start()');
    this.input.enqueue(this.tick + 1, events);
    this.#runningStep = true;
    try {
      this.#tick++;
      this.#physics.sync();
      this.input.consume(this.tick);
      // Freeze membership before gameplay. New listeners start next tick,
      // even if registered from an input-independent physics callback.
      const animation = this.#animation.order();
      const after = this.#afterPhysics.order();
      this.#ticks.run(this.tick);
      const batch = this.#physics.submit(this.#host(), this.tick);
      this.levels[physicsReady]();
      this.#physics.dispatch(batch, this.events);
      if (animation.length) {
        this.#animation.run(this.tick, animation);
        // An animated ancestor can move a body's local frame. Its world
        // pose must still match Rust before IK, cameras or save hooks run.
        this.#physics.sync();
      }
      this.#afterPhysics.run(this.tick, after);
    } finally {
      this.#runningStep = false;
    }
  }

  #materials() {
    const entries = new Map(),
      invalid = [];
    this.scene.traverse((object) => {
      this.id(object);
      if (!object.material) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (entries.has(material)) continue;
        const id = this.id(material);
        entries.set(material, id);
        for (const property of ['roughness', 'metalness', 'opacity']) {
          const value = material[property];
          if (value === undefined || (Number.isFinite(value) && value >= 0 && value <= 1)) continue;
          const safe = Number.isFinite(value) ? Math.max(0, Math.min(value, 1)) : 1;
          this.diagnose(
            'MAT_RANGE',
            this.id(object),
            {
              property,
              value: Number.isFinite(value) ? value : String(value),
              min: 0,
              max: 1,
              preview: safe,
            },
            'Set ' + property + ' to a finite number in [0, 1].',
            id,
          );
          invalid.push({ material, property, value, safe });
        }
      }
    });
    return { entries, invalid };
  }

  render(renderer = this.renderer, { diagnostic = false } = {}) {
    if (!renderer) throw new Error('Headless games need an explicit renderer for screenshots');
    this.#physics.sync();
    if (this.levels.detail?.size) this.levels.detail.update(this.camera);
    const { invalid } = this.#materials();
    if (invalid.length && !diagnostic) throw new Error('MAT_RANGE: inspect game.diagnostics');
    // A pass may reserve a final overlay scene. ColorGrade deliberately
    // captures UI with the world, while Bloom resolves it after the blur.
    const pass = renderer === this.renderer && this.postProcess?.enabled ? this.postProcess : null;
    const uiRoot = pass ? (pass.overlayRoot ?? this.scene) : (renderer.overlayRoot ?? this.scene);
    const overlay = this.hud.overlay(uiRoot, this.camera);
    let detachUI;
    try {
      for (const entry of invalid) entry.material[entry.property] = entry.safe;
      detachUI = this.ui.overlay(uiRoot, this.camera);
      if (pass) pass.render(renderer, this.scene, this.camera);
      else renderer.render(this.scene, this.camera);
    } finally {
      detachUI?.();
      overlay?.removeFromParent();
      for (const entry of invalid) entry.material[entry.property] = entry.value;
    }
  }

  snapshot() {
    const query = this.#queryScene();
    const { entries } = this.#materials();
    const registered = this.levels.objectIndex();
    const scene = [],
      materials = [];
    for (const [m, id] of entries) {
      materials.push({
        id,
        name: m.name,
        type: m.type,
        color: m.color?.getHex(),
        roughness: m.roughness,
        metalness: m.metalness,
        opacity: m.opacity,
      });
    }
    this.scene.traverse((object) => {
      const id = this.id(object);
      const item = {
        id,
        name: object.name,
        type: object.type,
        parent: object === this.scene ? null : this.id(object.parent),
        position: object.position.toArray(),
        worldPosition: query.position(id).toArray(),
        effectiveVisible: query.visible(id),
        visible: object.visible,
      };
      const binding = registered.get(object);
      if (binding) Object.assign(item, binding);
      if (object.material)
        item.material = Array.isArray(object.material)
          ? object.material.map((m) => this.id(m))
          : this.id(object.material);
      const body = this.#physics.describe(object);
      if (body) item.body = body;
      scene.push(item);
    });
    return {
      tick: this.tick,
      seed: this.seed,
      scene,
      materials,
      hud: this.hud.snapshot(),
      ui: this.ui.snapshot(),
      level: this.levels.current,
      ...this.levels.gameplay(),
      detail: this.levels.detail?.size ? this.levels.detail.snapshot() : undefined,
      ...(this.progress && { progress: copyState(this.progress.snapshot()) }),
      sceneSync: query.sceneSync,
      events: this.events.map((e) => ({ ...e })),
      diagnostics: this.diagnostics.map((d) => ({ ...d, evidence: { ...d.evidence } })),
      bridge: this.physics.bridge,
    };
  }
}

export { GamePanel } from './ui.js';
export { GameSession } from './session.js';

export { GridNavigator } from './navigator.js';

export * from './npc.js';
export * from './hunt.js';

export { DetailLevels } from './detail.js';

export { Squad } from './squad.js';


export { RPG } from './rpg.js';

export { StaticScatter } from './scatter.js';

export { WorldClock } from './world.js';
export { Atmosphere } from './atmosphere.js';

export { streamCells } from './regions.js';
