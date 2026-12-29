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
import { loadScene } from './scene-asset.js';
import { Levels, levelTransition, physicsReady } from './levels.js';
import { controllerFor } from './npc.js';
import { Models } from './models.js';
import { GameAudio } from './audio.js';
import { GameUI } from './ui.js';
import { Input, attachControls } from './controls.js';
export { Actors, GameAssets, Levels, Models, GameAudio, GameUI };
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
const kinds = { static: 1, dynamic: 2, sensor: 3, trigger: 9, character: 14, kinematic: 15 };
const rampKinds = { '+x': 10, '-x': 11, '+z': 12, '-z': 13 };
const physicsEvents = [null, 'collision', 'pickup', 'triggerEnter', 'triggerExit'];
const finite = (x) => Number.isFinite(x) && Math.abs(x) <= 1e12;

function queryVector(v) {
  const xyz = v?.isVector3 ? v.toArray() : v;
  if (!Array.isArray(xyz) || xyz.length !== 3 || !xyz.every(finite))
    throw new TypeError('Expected a finite xyz tuple or Vector3');
  return xyz;
}

function checkRadius(radius) {
  if (!finite(radius) || Math.fround(radius) <= 0)
    throw new RangeError('Expected a positive finite radius up to 1e12');
}

function listen(set, callback) {
  set.add(callback);
  return () => set.delete(callback);
}

// Cache registration order across steps. A transition can cancel callbacks
// in either phase while a step is already using the previous order.
class StepCallbacks {
  #callbacks = new Set();
  #order;

  add(callback) {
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

// One handle per live attachment. Stable inspector ids refer to the scene
// object, while the protocol can reuse a slot only at the next generation.
class Physics {
  #game;
  #bySlot = new Map();
  #free = [];
  #commands = [];
  #simulation;
  #retired = [];
  #gravity;
  #characters = 0;
  byObject = new Map();
  bridge = { calls: 0, bytes: 0 };

  constructor(game, gravity) {
    this.#game = game;
    if (!finite(gravity) || gravity > 0) throw new RangeError('Expected gravity <= 0');
    this.#gravity = gravity;
    this.#commands.push(8, 0, 0, 0, gravity, 0, 0, 0, 0);
  }

  raycast(origin, direction, options) {
    return this.#cast(origin, direction, 0, options);
  }

  sweepSphere(origin, radius, direction, options) {
    checkRadius(radius);
    return this.#cast(origin, direction, radius, options);
  }

  overlapSphere(center, radius, options) {
    checkRadius(radius);
    const result = this.#query('overlapSphere', [...queryVector(center), radius], options);
    const bodies = [];
    if (!result) return bodies;
    for (let i = 1; i < result.length; i += 2)
      bodies.push(this.#state(result[i], result[i + 1]).body);
    return bodies;
  }

  #cast(origin, direction, radius, options = {}) {
    const { maxDistance = 1e12 } = options;
    const start = queryVector(origin);
    const dir = queryVector(direction);
    if (!dir.some((x) => Math.fround(x) !== 0) || !finite(maxDistance) || maxDistance < 0)
      throw new RangeError('Expected a nonzero direction and nonnegative range up to 1e12');
    const result = this.#query(
      radius ? 'sweepSphere' : 'raycast',
      [...start, ...dir, maxDistance],
      options,
      radius,
    );
    if (!result || result.length === 1) return null;
    return {
      body: this.#state(result[1], result[2]).body,
      distance: result[3],
      point: new Vector3().fromArray(result, 4),
      normal: new Vector3().fromArray(result, 7),
    };
  }

  #query(method, header, { exclude, includeSensors = false, mask = 0xffffffff } = {}, radius) {
    if (typeof includeSensors !== 'boolean') throw new TypeError('Expected boolean includeSensors');
    // JS bitwise expressions involving layer 31 produce signed int32 values.
    if (!Number.isInteger(mask) || mask < -0x80000000 || mask > 0xffffffff)
      throw new RangeError('Expected a 32-bit query mask');
    const overlap = method === 'overlapSphere';
    const version = overlap || mask >>> 0 !== 0xffffffff ? 2 : 1;
    header.push(+includeSensors);
    if (radius) header.push(radius);
    if (version === 2) header.push(mask & 0xffff, mask >>> 16);
    const skip = this.#retired.slice();
    if (exclude !== undefined) {
      const state = this.byObject.get(exclude?.object);
      if (!state || state.body !== exclude)
        throw new Error('TIDE_STALE_HANDLE: invalid query exclusion');
      skip.push(state.slot, state.generation);
    }
    if (!this.#simulation) return null;
    const input = new Float32Array([version, ...header, ...skip]);
    if (!this.#simulation[method])
      throw new Error(
        (overlap ? 'TIDE_MISSING_OVERLAP' : 'TIDE_MISSING_SWEEP') +
          ': rebuild the Tide3D game host',
      );
    const result = this.#simulation[method](input);
    if (
      !(result instanceof Float32Array) ||
      result[0] !== version ||
      (overlap ? result.length % 2 !== 1 : result.length !== 1 && result.length !== 10)
    )
      throw new Error(
        (overlap ? 'TIDE_INVALID_OVERLAP' : 'TIDE_INVALID_RAY') + ': mismatched query output',
      );
    this.bridge.calls++;
    this.bridge.bytes += input.byteLength + result.byteLength;
    return result;
  }

  character(object, options = {}) {
    return this.attach(object, { ...options, type: 'character' });
  }

  kinematic(object, options = {}) {
    return this.attach(object, { ...options, type: 'kinematic' });
  }

  attach(
    object,
    {
      type,
      collider,
      size,
      uphill,
      onEnter,
      onExit,
      radius = 0.34,
      height = 1.8,
      speed = 5,
      jumpHeight = 1.2,
      collisionLayer = 0,
      collisionMask = 0xffffffff,
      collisionYaw = 0,
      queryLayer = 0,
      queryYaw = collisionYaw,
      mass = 1,
      restitution = 0,
      friction = 0,
    },
  ) {
    collider ??= type === 'character' ? 'capsule' : 'box';
    if (!object?.isObject3D || !Object.prototype.hasOwnProperty.call(kinds, type))
      throw new TypeError('Expected a Three object and a supported body type');
    let kind = kinds[type];
    const character = type === 'character';
    if (character) {
      if (collider !== 'capsule' || size !== undefined || uphill !== undefined)
        throw new TypeError('Characters use radius and height for a vertical capsule');
      if (
        ![radius, height, speed, jumpHeight].every(finite) ||
        radius < 0.0005 ||
        height < 2 * radius ||
        speed < 0 ||
        jumpHeight < 0
      )
        throw new RangeError(
          'Expected positive radius, height >= diameter and nonnegative speed and jumpHeight',
        );
      size = [2 * radius, height, 2 * radius];
    } else if (collider === 'ramp') {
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
    if (!Number.isInteger(collisionLayer) || collisionLayer < 0 || collisionLayer > 31)
      throw new RangeError('Expected collisionLayer from 0 to 31');
    if (!Number.isInteger(collisionMask) || collisionMask < -0x80000000 || collisionMask > 0xffffffff)
      throw new RangeError('Expected a 32-bit collisionMask');
    const fixed = collider === 'box' && (type === 'static' || type === 'kinematic');
    if (!finite(collisionYaw) || (collisionYaw !== 0 && (!fixed || !size)))
      throw new RangeError('Expected finite collisionYaw on a fixed box with explicit size');
    if (!finite(mass) || mass < 1e-6 || (type !== 'dynamic' && mass !== 1))
      throw new RangeError('Expected dynamic mass between 1e-6 and 1e12');
    if (
      ![friction, restitution].every((v) => finite(v) && v >= 0 && v <= 1) ||
      ((friction || restitution) && !fixed && type !== 'dynamic')
    )
      throw new RangeError('Expected box friction and restitution from 0 to 1');
    if (!Number.isInteger(queryLayer) || queryLayer < 0 || queryLayer > 31)
      throw new RangeError('Expected queryLayer from 0 to 31');
    if (!finite(queryYaw) || (queryYaw !== 0 && (collider !== 'box' || !size)))
      throw new RangeError('Expected a finite queryYaw on a box with explicit size');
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
    if (collisionLayer || collisionMask >>> 0 !== 0xffffffff || collisionYaw)
      this.#commands.push(
        18, slot, generation, collisionLayer, collisionMask & 0xffff, collisionMask >>> 16,
        collisionYaw, 0, 0,
      );
    if (mass !== 1 || friction || restitution)
      this.#commands.push(19, slot, generation, mass, friction, restitution, 0, 0, 0);
    if (queryLayer || queryYaw !== collisionYaw)
      this.#commands.push(17, slot, generation, queryLayer, queryYaw, 0, 0, 0, 0);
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
      if ((op === 4 || op === 5) && type !== 'dynamic' && !character)
        throw new Error('Velocity and impulses require a dynamic body');
      if (![x, y, z].every(finite)) throw new RangeError('Expected finite motion values');
      this.#commands.push(op, slot, generation, x, y, z, 0, 0, 0);
    };
    if (character) this.#characters++;
    const api = {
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
      ...(type === 'kinematic' && { moveTo: (x, y, z) => command(16, x, y, z) }),
      ...(character && {
        walk: ([x, z], multiplier = 1) => {
          if (![x, z, multiplier].every(finite) || multiplier < 0)
            throw new RangeError('Expected a finite XZ axis and nonnegative speed factor');
          const v = (speed * multiplier) / Math.max(1, Math.hypot(x, z));
          command(4, x * v, 0, z * v);
        },
        jump: () => {
          if (this.#bySlot.get(slot) !== state)
            throw new Error('TIDE_STALE_HANDLE: released character');
          if (
            !state.grounded ||
            state.jumpTick === this.#game.tick ||
            !jumpHeight ||
            !this.#gravity
          )
            return false;
          // Semi-implicit Euler applies gravity before the first displacement.
          const impulse = Math.sqrt(-2 * this.#gravity * jumpHeight) - this.#gravity / (2 * hz);
          command(5, 0, impulse, 0);
          state.jumpTick = this.#game.tick;
          return true;
        },
      }),
      destroy: () => {
        if (state.pending !== null) this.#create(state);
        command(7);
        if (character) this.#characters--;
        this.#retired.push(slot, generation);
        this.#free.push([slot, generation + 1]);
        this.byObject.delete(object);
        this.#bySlot.delete(slot);
      },
    };
    if (character) {
      Object.defineProperties(api, {
        grounded: { enumerable: true, get: () => state.grounded ?? false },
        support: { enumerable: true, get: () => state.support ?? null },
      });
    }
    state.body = Object.freeze(api);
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
    if (this.#characters) {
      const poses = simulation.characterStates();
      if (
        !(poses instanceof Float32Array) ||
        poses[0] !== 1 ||
        poses[1] !== tick ||
        poses[2] !== this.#characters ||
        poses.length !== 3 + 5 * this.#characters
      )
        throw new Error('TIDE_INVALID_BATCH: mismatched character states');
      this.bridge.calls++;
      this.bridge.bytes += poses.byteLength;
      for (let j = 3; j < poses.length; j += 5) {
        const state = this.#state(poses[j], poses[j + 1]);
        state.grounded = poses[j + 2] === 1;
        state.support = poses[j + 3] ? this.#state(poses[j + 3], poses[j + 4]).body : null;
      }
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
  #ticks = new StepCallbacks();
  #afterPhysics = new StepCallbacks();
  #pickups = new Set();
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
    this.physics = new Physics(this, gravity);
    this.#progress = new Progress({ storage, saveKey });
    this.quests = this.#progress.quests;
    this.assets = new GameAssets();
    this.actors = new Actors(this);
    this.levels = new Levels(this, this.#progress);
    this.models = new Models(this);
    this.audio = new GameAudio(camera);
    this.ui = new GameUI((mount) => this.input.unmount(mount));
  }

  loadScene(layout, files) {
    return loadScene(this.models, layout, files);
  }
  save(data) {
    return this.#progress.save(data);
  }
  #beforeRestore(operation) {
    // A transition owns a snapshot that could overwrite the incoming checkpoint.
    if (this.levels[levelTransition])
      throw Error('Call game.' + operation + '() outside a level transition');
  }
  load(snapshot) {
    this.#beforeRestore('load');
    return this.#progress.load(snapshot);
  }
  loadOr(initial) {
    this.#beforeRestore('loadOr');
    return this.#progress.loadOr(initial);
  }
  restart(initial) {
    this.#beforeRestore('restart');
    return this.#progress.restart(initial);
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
    return this.#ticks.add(callback);
  }
  afterPhysics(callback) {
    if (typeof callback !== 'function') throw TypeError('Expected an afterPhysics callback');
    // A cancelled and re-added function must not inherit its old turn.
    return this.#afterPhysics.add((step) => callback(step));
  }
  onPickup(callback) {
    return listen(this.#pickups, callback);
  }

  start() {
    if (!this.#started) {
      this.physics.submit(this.#host(), 0);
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
      this.tick++;
      this.physics.sync();
      this.input.consume(this.tick);
      // Both phases belong to the level that received this tick. A new
      // level built by onTick or a physics event starts on the next tick.
      const after = this.#afterPhysics.order();
      this.#ticks.run(this.tick);
      const batch = this.physics.submit(this.#host(), this.tick);
      this.levels[physicsReady]();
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
    this.physics.sync();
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

export { streamCells } from './regions.js';
