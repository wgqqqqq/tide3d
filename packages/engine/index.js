import {
  DataTexture,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  TideRenderer,
  Vector3,
} from '@tide3d/three';
import { Progress } from './progress.js';
import { Actors, GameAssets } from './gameplay.js';
import { Levels } from './levels.js';
import { controllerFor } from './npc.js';
import { Models } from './models.js';
import { GameAudio } from './audio.js';
import { GameUI } from './ui.js';
export { Actors, GameAssets, Levels, Models, GameAudio, GameUI };
export { NavGrid } from './navigation.js';

const hz = 60;
const kinds = { static: 1, dynamic: 2, sensor: 3, trigger: 9 };
const rampKinds = { '+x': 10, '-x': 11, '+z': 12, '-z': 13 };
const physicsEvents = [null, 'collision', 'pickup', 'triggerEnter', 'triggerExit'];
const finite = (x) => Number.isFinite(x) && Math.abs(x) <= 1e12;

function listen(set, callback) {
  set.add(callback);
  return () => set.delete(callback);
}

class Input {
  #queue = new Map();
  #held = new Set();
  #actions = new Map();
  #game;

  constructor(game) {
    this.#game = game;
  }

  set(action, pressed) {
    this.enqueue(this.#game.tick + 1, [{ action, pressed }]);
  }

  on(action, callback) {
    if (typeof action !== 'string' || !action || typeof callback !== 'function')
      throw TypeError('Expected an input action and callback');
    if (!this.#actions.has(action)) this.#actions.set(action, new Set());
    const listeners = this.#actions.get(action);
    listeners.add(callback);
    return () => {
      if (listeners.delete(callback) && !listeners.size) this.#actions.delete(action);
    };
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
        // An action can switch levels. Drop removed listeners, but never
        // deliver this same press to listeners installed during the switch.
        const listeners = this.#actions.get(event.action);
        if (listeners) {
          for (const fn of [...listeners]) if (listeners.has(fn)) fn(event);
        }
      }
    }
  }
}

// One floating directional pad and independent interaction fingers. Both
// hosts use normalized top-left coordinates; keep each finger's original role.
function touchControls(canvas, set, hitPanel, allowPad) {
  let stick;
  const buttons = new Set();
  const panels = new Set();
  function move(dx, dy) {
    set('left', dx < -0.04);
    set('right', dx > 0.04);
    set('up', dy < -0.04);
    set('down', dy > 0.04);
  }
  function touch(id, phase, x, y) {
    if (phase === 'start') {
      if (stick?.id === id || buttons.has(id) || panels.has(id)) return;
      if (hitPanel(x, y)) {
        panels.add(id);
        return;
      }
      if (!allowPad) return;
      if (x < 0.5) stick ??= { id, x, y };
      else {
        buttons.add(id);
        set('interact', true);
      }
    } else if (phase === 'move' && stick?.id === id) {
      move(x - stick.x, y - stick.y);
    } else if (phase === 'end' || phase === 'cancel') {
      if (panels.delete(id)) return;
      if (stick?.id === id) {
        stick = undefined;
        move(0, 0);
      }
      if (buttons.delete(id) && !buttons.size) set('interact', false);
    }
  }
  const phases = {
    pointerdown: 'start',
    pointermove: 'move',
    pointerup: 'end',
    pointercancel: 'cancel',
    lostpointercapture: 'cancel',
  };
  const pointer = (event) => {
    const id = event.pointerId;
    const phase = phases[event.type];
    if (phase === 'start') {
      if (event.button > 0) return;
      if (event.isTrusted !== false) canvas.setPointerCapture?.(id);
    } else if (stick?.id !== id && !buttons.has(id) && !panels.has(id)) return;
    const rect = canvas.getBoundingClientRect();
    touch(
      id,
      phase,
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    );
  };
  const previous = canvas?.style.touchAction;
  if (canvas) {
    canvas.style.touchAction = 'none';
    for (const type of Object.keys(phases)) canvas.addEventListener(type, pointer);
  }
  return {
    touch,
    reset() {
      stick = undefined;
      buttons.clear();
      panels.clear();
    },
    detach() {
      if (!canvas) return;
      for (const type of Object.keys(phases)) canvas.removeEventListener(type, pointer);
      canvas.style.touchAction = previous;
    },
  };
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

// One handle per live attachment. Stable inspector ids refer to the scene
// object, while the protocol can reuse a slot only at the next generation.
class Physics {
  #game;
  #bySlot = new Map();
  #free = [];
  #commands = [];
  #simulation;
  #retired = [];
  byObject = new Map();
  bridge = { calls: 0, bytes: 0 };

  constructor(game, gravity) {
    this.#game = game;
    if (!finite(gravity) || gravity > 0) throw new RangeError('Expected gravity <= 0');
    this.#commands.push(8, 0, 0, 0, gravity, 0, 0, 0, 0);
  }

  raycast(origin, direction, { maxDistance = 1e12, exclude, includeSensors = false } = {}) {
    const vector = (v) => {
      const xyz = v?.isVector3 ? v.toArray() : v;
      if (!Array.isArray(xyz) || xyz.length !== 3 || !xyz.every(finite))
        throw new TypeError('Expected a finite xyz tuple or Vector3');
      return xyz;
    };
    const start = vector(origin);
    const dir = vector(direction);
    if (!dir.some((x) => Math.fround(x) !== 0) || !finite(maxDistance) || maxDistance < 0)
      throw new RangeError('Expected a nonzero direction and nonnegative range up to 1e12');
    if (typeof includeSensors !== 'boolean') throw new TypeError('Expected boolean includeSensors');
    const skip = this.#retired.slice();
    if (exclude !== undefined) {
      const state = this.byObject.get(exclude?.object);
      if (!state || state.body !== exclude) throw new Error('TIDE_STALE_HANDLE: invalid ray exclusion');
      skip.push(state.slot, state.generation);
    }
    if (!this.#simulation) return null;
    const input = new Float32Array([1, ...start, ...dir, maxDistance, +includeSensors, ...skip]);
    const result = this.#simulation.raycast(input);
    if (
      !(result instanceof Float32Array) ||
      result[0] !== 1 ||
      (result.length !== 1 && result.length !== 10)
    )
      throw new Error('TIDE_INVALID_RAY: mismatched query output');
    this.bridge.calls++;
    this.bridge.bytes += input.byteLength + result.byteLength;
    if (result.length === 1) return null;
    return {
      body: this.#state(result[1], result[2]).body,
      distance: result[3],
      point: new Vector3().fromArray(result, 4),
      normal: new Vector3().fromArray(result, 7),
    };
  }

  attach(object, { type, collider = 'box', size, uphill, onEnter, onExit }) {
    if (!object?.isObject3D || !Object.prototype.hasOwnProperty.call(kinds, type))
      throw new TypeError('Expected a Three object and a static, dynamic, sensor or trigger body');
    let kind = kinds[type];
    if (collider === 'ramp') {
      if (type !== 'static' || !size || !Object.prototype.hasOwnProperty.call(rampKinds, uphill))
        throw new TypeError('Expected a static ramp with size and uphill +x, -x, +z or -z');
      if (size.some((x) => x < 1e-6)) throw new RangeError('Ramp dimensions must be at least 1e-6');
      kind = rampKinds[uphill];
    } else if (collider !== 'box' || uphill !== undefined) {
      throw new TypeError('Expected a box or static ramp collider');
    }
    for (const callback of [onEnter, onExit]) {
      if (callback !== undefined && (type !== 'trigger' || typeof callback !== 'function'))
        throw new TypeError('onEnter and onExit must be functions on a trigger');
    }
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
      onEnter,
      onExit,
      pending: this.#commands.length,
      position: object.getWorldPosition(new Vector3()),
      velocity: new Vector3(),
      local: null,
    };
    this.#commands.push(kind, slot, generation, 0, 0, 0, 0, 0, 0);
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
        this.#retired.push(slot, generation);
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

  submit(simulation, tick) {
    for (const state of this.byObject.values()) if (state.pending !== null) this.#create(state);
    const input = new Float32Array(2 + this.#commands.length);
    input[0] = 1;
    input[1] = tick;
    input.set(this.#commands, 2);
    const result = simulation.submit(input);
    const [version, step, count, eventCount] = result;
    if (
      !(result instanceof Float32Array) ||
      version !== 1 ||
      tick !== step ||
      count !== this.#bySlot.size ||
      result.length !== 4 + 9 * count + 5 * eventCount
    )
      throw new Error('TIDE_INVALID_BATCH: mismatched simulation output');
    this.#simulation = simulation;
    this.#retired.length = 0;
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
  tick = 0;
  #ids = new WeakMap();
  #nextId = 1;
  #seen = new Set();
  #ticks = new Set();
  #tickOrder;
  #pickups = new Set();
  #started = false;
  #runningStep = false;
  #remaining = 0;
  #detach;
  #autoSize = false;
  #touch;
  #keys;
  #panelInput;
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
    touch = false,
    keys = {},
    panelInput = false,
  }) {
    if (!scene?.isScene || !camera?.isCamera)
      throw new TypeError('Expected a Three scene and camera');
    this.scene = scene;
    this.camera = camera;
    this.seed = seed;
    this.renderer = renderer;
    this.#touch = touch;
    this.#keys = { ...keys };
    this.#panelInput = panelInput;
    this.physics = new Physics(this, gravity);
    this.#progress = new Progress({ storage, saveKey });
    this.quests = this.#progress.quests;
    this.assets = new GameAssets();
    this.actors = new Actors(this);
    this.levels = new Levels(this, this.#progress);
    this.models = new Models(this);
    this.audio = new GameAudio(camera);
    this.ui = new GameUI();
  }

  save(data) {
    return this.#progress.save(data);
  }
  load(snapshot) {
    return this.#progress.load(snapshot);
  }

  npc(id) {
    return controllerFor(this.find(id));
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
    this.physics.sync();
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
    this.#ticks.add(callback);
    this.#tickOrder = undefined;
    return () => {
      if (this.#ticks.delete(callback)) this.#tickOrder = undefined;
    };
  }
  onPickup(callback) {
    return listen(this.#pickups, callback);
  }

  start() {
    if (!this.#started) {
      this.physics.submit(this.#host(), 0);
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
    const keys = {
      __proto__: null,
      ArrowLeft: 'left',
      ArrowRight: 'right',
      ArrowUp: 'up',
      ArrowDown: 'down',
      Space: 'jump',
      KeyE: 'interact',
      KeyR: 'restart',
      ...this.#keys,
    };
    const host = globalThis.__tideHost;
    if (host) host.game = true;
    // Combine keyboard and touch without letting one cancel the other.
    const held = new Map();
    const control = (source, action, pressed) => {
      const before = held.get(action) ?? 0;
      const after = pressed ? before | source : before & ~source;
      if (before === after) return;
      held.set(action, after);
      if (!!before !== !!after) this.input.set(action, !!after);
    };
    const hitPanel = (u, v) => {
      const action = this.#panelInput && this.ui.hit(u, v);
      if (!action) return false;
      control(4, action, true);
      control(4, action, false);
      return true;
    };
    // Native fingers arrive without pointerdown. On Web the canvas handles
    // both UI and gestures, so its bubbling event must not hit the UI twice.
    const canvas = this.#touch && !host?.native ? this.renderer.domElement : null;
    const pad =
      this.#touch || (host?.native && this.#panelInput)
        ? touchControls(
            canvas,
            (action, pressed) => control(2, action, pressed),
            hitPanel,
            this.#touch,
          )
        : null;
    if (host && pad) host.touch = pad.touch;
    const pressedKeys = new Set();
    const key = (e) => {
      const action = keys[e.code];
      if (!action || e.repeat) return;
      e.preventDefault?.();
      if (e.type === 'keydown') pressedKeys.add(e.code);
      else {
        pressedKeys.delete(e.code);
        for (const code of pressedKeys) if (keys[code] === action) return;
      }
      control(1, action, e.type === 'keydown');
    };
    const release = () => {
      pad?.reset();
      pressedKeys.clear();
      for (const [action, sources] of held) if (sources) this.input.set(action, false);
      held.clear();
    };
    const bindings = { keydown: key, keyup: key, blur: release };
    if (this.#panelInput) {
      bindings.pointerdown = (event) => {
        if (event.button !== 0 || (canvas && event.target === canvas)) return;
        const { left, top, width, height } = this.renderer.domElement.getBoundingClientRect();
        if (!width || !height) return;
        hitPanel((event.clientX - left) / width, (event.clientY - top) / height);
      };
    }
    if (this.#autoSize) {
      bindings.resize = () => {
        const { innerWidth: w, innerHeight: h } = globalThis;
        const p = this.camera.projectionMatrix.elements;
        const aspect = p[5] / p[0];
        if (host?.fullSurface) {
          this.renderer.setPixelRatio(globalThis.devicePixelRatio || 1);
          this.renderer.setSize(w, h);
        } else if (host?.native) this.renderer.setSize(w, h);
        else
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
      pad?.detach();
      if (host) {
        host.game = false;
        if (pad && host.touch === pad.touch) delete host.touch;
      }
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
      // A tick may replace the entire level. New patrols begin next tick,
      // and removed callbacks never run after their level is retired.
      const order = (this.#tickOrder ??= [...this.#ticks]);
      for (const callback of order) {
        if (!this.#tickOrder && !this.#ticks.has(callback)) continue;
        callback({ tick: this.tick, delta: 1 / hz });
      }
      const batch = this.physics.submit(this.#host(), this.tick);
      for (const [kind, actor, other] of batch) {
        // A previous callback may have unloaded a level and reused these
        // objects or slots. Never send an old event to a new attachment.
        const state = this.physics.byObject.get(other.object);
        if (state?.body !== other || this.physics.byObject.get(actor.object)?.body !== actor)
          continue;
        const type = physicsEvents[kind];
        if (!type) throw new Error('TIDE_INVALID_BATCH: unknown physics event');
        this.events.push({ tick: this.tick, type, a: actor.id, b: other.id });
        if (type === 'triggerEnter' || type === 'triggerExit') {
          const callback = type === 'triggerEnter' ? state.onEnter : state.onExit;
          callback?.(actor);
        } else if (type === 'pickup') {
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
    if (this.levels.detail?.size) this.levels.detail.update(this.camera);
    const { invalid } = this.#materials();
    if (invalid.length && !diagnostic) throw new Error('MAT_RANGE: inspect game.diagnostics');
    const uiRoot = renderer.overlayRoot ?? this.scene;
    const overlay = this.hud.overlay(uiRoot, this.camera);
    let detachUI;
    try {
      for (const entry of invalid) entry.material[entry.property] = entry.safe;
      detachUI = this.ui.overlay(uiRoot, this.camera);
      renderer.render(this.scene, this.camera);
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
      const npc = controllerFor(object);
      if (npc) item.npc = npc.snapshot();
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
      ui: this.ui.snapshot(),
      level: this.levels.current,
      ...this.levels.gameplay(),
      detail: this.levels.detail?.size ? this.levels.detail.snapshot() : undefined,
      quests: this.quests.snapshot(),
      sceneSync: query.sceneSync,
      events: this.events.map((e) => ({ ...e })),
      diagnostics: this.diagnostics.map((d) => ({ ...d, evidence: { ...d.evidence } })),
      bridge: { ...this.physics.bridge },
    };
  }
}

export { GamePanel } from './ui.js';
export { GameSession } from './session.js';

export { GridNavigator } from './navigator.js';

export { NPC } from './npc.js';

export { DetailLevels } from './detail.js';

export { Squad } from './squad.js';

export { Party } from './party.js';

export { RPG } from './rpg.js';

export { StaticScatter } from './scatter.js';

export { WorldClock, Escort } from './world.js';
export { Atmosphere } from './atmosphere.js';
