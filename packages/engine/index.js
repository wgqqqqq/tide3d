import {
  DataTexture,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  TideRenderer,
  Vector3,
} from '@tide3d/three';

const hz = 60;
const kinds = { static: 1, dynamic: 2, sensor: 3 };
const finite = (x) => Number.isFinite(x) && Math.abs(x) <= 1e12;

function listen(set, callback) {
  set.add(callback);
  return () => set.delete(callback);
}

class Input {
  #queue = new Map();
  #held = new Set();
  #actions = new Map();

  on(action, callback) {
    if (!this.#actions.has(action)) this.#actions.set(action, new Set());
    return listen(this.#actions.get(action), callback);
  }

  held(action) {
    return this.#held.has(action);
  }

  enqueue(next, events) {
    for (const { tick = next, action, pressed } of events) {
      if (
        !Number.isSafeInteger(tick) ||
        tick < next ||
        typeof action !== 'string' ||
        !action ||
        typeof pressed !== 'boolean'
      )
        throw new TypeError('Expected a future tick, action and boolean pressed');
      if (!this.#queue.has(tick)) this.#queue.set(tick, []);
      this.#queue.get(tick).push({ tick, action, pressed });
    }
  }

  consume(tick) {
    const events = this.#queue.get(tick);
    if (!events) return;
    this.#queue.delete(tick);
    for (const event of events) {
      if (!event.pressed) this.#held.delete(event.action);
      else if (!this.held(event.action)) {
        this.#held.add(event.action);
        for (const fn of this.#actions.get(event.action) ?? []) fn(event);
      }
    }
  }
}

// One handle per live attachment. Stable inspector ids refer to the scene
// object, while the protocol can reuse a slot only at the next generation.
class Physics {
  #game;
  #simulation;
  #bySlot = new Map();
  #free = [];
  #commands = [];
  byObject = new Map();
  bridge = { calls: 0, bytes: 0 };

  constructor(game, gravity) {
    this.#game = game;
    if (!finite(gravity) || gravity > 0) throw new RangeError('Expected gravity <= 0');
    this.#commands.push(8, 0, 0, 0, gravity, 0, 0, 0, 0);
  }

  attach(object, { type, collider = 'box', size }) {
    if (
      !object?.isObject3D ||
      !Object.prototype.hasOwnProperty.call(kinds, type) ||
      collider !== 'box'
    )
      throw new TypeError('Expected a Three object and a static, dynamic or sensor box');
    if (this.byObject.has(object)) throw new Error('Object already has a body');
    if (!size && object.geometry?.type !== 'BoxGeometry')
      throw new TypeError('Provide world size [x,y,z] for non-box geometry');
    if (size && (size.length !== 3 || !size.every((x) => finite(x) && x > 0)))
      throw new RangeError('Expected positive box dimensions');
    const [slot, generation] = this.#free.pop() ?? [this.#bySlot.size + 1, 1];
    const id = this.#game.id(object);
    const state = {
      slot,
      generation,
      size: size?.slice(),
      pending: this.#commands.length,
      position: object.getWorldPosition(new Vector3()),
      velocity: new Vector3(),
      local: null,
    };
    this.#commands.push(kinds[type], slot, generation, 0, 0, 0, 0, 0, 0);
    const command = (op, x = 0, y = 0, z = 0) => {
      if (this.#bySlot.get(slot) !== state) {
        this.#game.diagnose(
          'TIDE_STALE_HANDLE',
          id,
          { slot, generation },
          'Use the current body returned by attach().',
        );
        throw new Error('TIDE_STALE_HANDLE: released body ' + id);
      }
      if ((op === 4 || op === 5) && type !== 'dynamic')
        throw new Error('Velocity and impulses require a dynamic body');
      if (![x, y, z].every(finite)) throw new RangeError('Expected finite motion values');
      this.#commands.push(op, slot, generation, x, y, z, 0, 0, 0);
    };
    state.body = Object.freeze({
      id,
      object,
      type,
      get worldPosition() {
        return state.position.toArray();
      },
      get velocity() {
        return state.velocity.toArray();
      },
      move: (x, z) => command(4, x, 0, z),
      applyImpulse: (x, y, z) => command(5, x, y, z),
      teleport: (x, y, z) => command(6, x, y, z),
      destroy: () => {
        if (state.pending !== null) this.#create(state);
        command(7);
        this.#free.push([slot, generation + 1]);
        this.byObject.delete(object);
        this.#bySlot.delete(slot);
      },
    });
    this.byObject.set(object, state);
    this.#bySlot.set(slot, state);
    return state.body;
  }

  // Capture the last script transform on the tick that takes ownership.
  #create(state) {
    const { object } = state.body;
    object.getWorldPosition(state.position);
    if (!state.size) {
      const g = object.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      state.size = g.boundingBox
        .clone()
        .applyMatrix4(object.matrixWorld)
        .getSize(new Vector3())
        .toArray();
    }
    if (
      !state.position.toArray().every(finite) ||
      !state.size.every((x) => finite(x) && Math.fround(x / 2) > 0)
    )
      throw new RangeError('Expected finite world position and positive box dimensions');
    this.#commands.splice(state.pending + 3, 6, ...state.position.toArray(), ...state.size);
    state.pending = null;
  }

  // Rust owns translation in world space. Restore parents before children,
  // even when the scene was reparented or the handles were created out of order.
  sync() {
    const done = new Set();
    const restore = (state) => {
      if (!state.local || done.has(state)) return;
      done.add(state);
      const { object, id } = state.body;
      for (let p = object.parent; p; p = p.parent) {
        const parent = this.byObject.get(p);
        if (parent) restore(parent);
      }
      if (!object.position.equals(state.local)) {
        this.#game.diagnose(
          'PHYSICS_OWNERSHIP',
          id,
          { local: object.position.toArray(), expected: state.local.toArray() },
          'Use body.teleport(x, y, z) to change the physics world position.',
        );
      }
      object.position.copy(state.position);
      object.parent?.worldToLocal(object.position);
      state.local.copy(object.position);
      object.updateMatrix();
    };
    for (const state of this.byObject.values()) restore(state);
  }

  #state(slot, generation) {
    const state = this.#bySlot.get(slot);
    if (!state || state.generation !== generation)
      throw new Error('TIDE_STALE_HANDLE in simulation output');
    return state;
  }

  submit(tick) {
    if (!this.#simulation) {
      if (!globalThis.__tideHost?.createSimulation)
        throw new Error('TIDE_MISSING_SIMULATION: use a Tide3D host with createSimulation()');
      this.#simulation = globalThis.__tideHost.createSimulation();
    }
    for (const state of this.byObject.values()) if (state.pending !== null) this.#create(state);
    const input = new Float32Array(2 + this.#commands.length);
    input[0] = 1;
    input[1] = tick;
    input.set(this.#commands, 2);
    const result = this.#simulation.submit(input);
    const [version, step, count, eventCount] = result;
    if (
      !(result instanceof Float32Array) ||
      version !== 1 ||
      tick !== step ||
      count !== this.#bySlot.size ||
      result.length !== 4 + 9 * count + 5 * eventCount
    )
      throw new Error('TIDE_INVALID_BATCH: mismatched simulation output');
    this.#commands.length = 0;
    this.bridge.calls++;
    this.bridge.bytes += input.byteLength + result.byteLength;
    let i = 4;
    for (; i < 4 + 9 * count; i += 9) {
      const state = this.#state(result[i], result[i + 1]);
      state.position.fromArray(result, i + 3);
      state.velocity.fromArray(result, i + 6);
      state.local ??= state.body.object.position.clone();
    }
    this.sync();
    // Several actors can enter one sensor in the same batch. Resolve handles
    // before callbacks, then deliver a single pickup per consumable sensor.
    const events = [];
    for (; i < result.length; i += 5) {
      const a = this.#state(result[i + 1], result[i + 2]).body;
      const b = this.#state(result[i + 3], result[i + 4]).body;
      events.push([result[i], a, b]);
    }
    return events;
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

export class Game {
  input = new Input();
  hud = new Hud();
  diagnostics = [];
  events = [];
  tick = 0;
  #ids = new WeakMap();
  #nextId = 1;
  #seen = new Set();
  #ticks = new Set();
  #pickups = new Set();
  #started = false;
  #runningStep = false;
  #remaining = 0;
  #detach;
  #autoSize = false;

  constructor({ scene, camera, gravity = -18, seed = globalThis.__tideSeed ?? 0, renderer }) {
    if (!scene?.isScene || !camera?.isCamera)
      throw new TypeError('Expected a Three scene and camera');
    this.scene = scene;
    this.camera = camera;
    this.seed = seed;
    this.renderer = renderer;
    this.physics = new Physics(this, gravity);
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
    return listen(this.#ticks, callback);
  }
  onPickup(callback) {
    return listen(this.#pickups, callback);
  }

  start() {
    if (!this.#started) {
      this.physics.submit(0);
      this.#materials();
      this.#started = true;
    }
    if (globalThis.__tideAgent) {
      globalThis.__tideGame = this;
      return this;
    }
    if (this.#detach) return this;
    if (!this.renderer) {
      this.renderer = new TideRenderer();
      this.renderer.shadowMap.enabled = true;
      document.body.appendChild(this.renderer.domElement);
      this.#autoSize = true;
    }
    const keys = {
      ArrowLeft: 'left',
      ArrowRight: 'right',
      ArrowUp: 'up',
      ArrowDown: 'down',
      Space: 'jump',
    };
    const key = (e) => {
      const action = keys[e.code];
      if (!action || e.repeat) return;
      e.preventDefault?.();
      this.input.enqueue(this.tick + 1, [{ action, pressed: e.type === 'keydown' }]);
    };
    const release = () =>
      this.input.enqueue(
        this.tick + 1,
        Object.values(keys).map((action) => ({ action, pressed: false })),
      );
    const bindings = { keydown: key, keyup: key, blur: release };
    if (this.#autoSize) {
      bindings.resize = () => {
        const { innerWidth: w, innerHeight: h } = globalThis;
        const p = this.camera.projectionMatrix.elements;
        const aspect = p[5] / p[0];
        this.renderer.setSize(
          Math.floor(Math.min(w, h * aspect)),
          Math.floor(Math.min(h, w / aspect)),
        );
        this.renderer.domElement.style.margin = 'auto';
      };
      bindings.resize();
    }
    for (const [event, fn] of Object.entries(bindings)) globalThis.addEventListener?.(event, fn);
    this.#detach = () => {
      for (const [event, fn] of Object.entries(bindings))
        globalThis.removeEventListener?.(event, fn);
      release();
      this.renderer.setAnimationLoop(null);
    };
    let previous;
    this.renderer.setAnimationLoop((time) => {
      this.advance(previous === undefined ? 0 : Math.max(0, (time - previous) / 1000));
      previous = time;
      this.render(this.renderer);
    });
    return this;
  }

  stop() {
    this.#detach?.();
    this.#detach = undefined;
    this.#remaining = 0;
  }

  advance(seconds, events = []) {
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
      this.tick++;
      this.physics.sync();
      this.input.consume(this.tick);
      for (const callback of this.#ticks) callback({ tick: this.tick, delta: 1 / hz });
      const batch = this.physics.submit(this.tick);
      for (const [kind, actor, other] of batch) {
        const pickup = kind === 2;
        if (pickup && this.physics.byObject.get(other.object)?.body !== other) continue;
        this.events.push({
          tick: this.tick,
          type: pickup ? 'pickup' : 'collision',
          a: actor.id,
          b: other.id,
        });
        if (pickup) {
          other.object.visible = false;
          other.destroy();
          for (const callback of this.#pickups) callback(other, actor);
        }
      }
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
    this.physics.sync();
    const { invalid } = this.#materials();
    if (invalid.length && !diagnostic) throw new Error('MAT_RANGE: inspect game.diagnostics');
    const overlay = this.hud.overlay(this.scene, this.camera);
    try {
      for (const entry of invalid) entry.material[entry.property] = entry.safe;
      renderer.render(this.scene, this.camera);
    } finally {
      overlay?.removeFromParent();
      for (const entry of invalid) entry.material[entry.property] = entry.value;
    }
  }

  snapshot() {
    this.physics.sync();
    this.scene.updateMatrixWorld();
    const { entries } = this.#materials();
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
      const item = {
        id: this.id(object),
        name: object.name,
        type: object.type,
        parent: object.parent ? this.id(object.parent) : null,
        position: object.position.toArray(),
        worldPosition: new Vector3().setFromMatrixPosition(object.matrixWorld).toArray(),
        visible: object.visible,
      };
      if (object.material)
        item.material = Array.isArray(object.material)
          ? object.material.map((m) => this.id(m))
          : this.id(object.material);
      const state = this.physics.byObject.get(object);
      if (state)
        item.body = {
          type: state.body.type,
          slot: state.slot,
          generation: state.generation,
          velocity: state.body.velocity,
        };
      scene.push(item);
    });
    return {
      tick: this.tick,
      seed: this.seed,
      scene,
      materials,
      hud: this.hud.snapshot(),
      events: this.events.map((e) => ({ ...e })),
      diagnostics: this.diagnostics.map((d) => ({ ...d, evidence: { ...d.evidence } })),
      bridge: { ...this.physics.bridge },
    };
  }
}
