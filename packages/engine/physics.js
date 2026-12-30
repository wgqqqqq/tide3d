// Typed command bridge to Rust. Bodies publish detached poses, never engine records.
import { ObjectIds } from './identity.js';
import { Vector3 } from '@tide3d/three';
import { checkPosition, claimPosition, releasePosition } from './position-owner.js';

const kinds = { static: 1, dynamic: 2, sensor: 9, character: 14, kinematic: 15 };
const rampKinds = { '+x': 10, '-x': 11, '+z': 12, '-z': 13 };
const physicsEvents = { 1: 'collision', 3: 'sensorEnter', 4: 'sensorExit' };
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

const PHYSICS_VERSION = 2;

// One handle per live attachment. Stable inspector ids refer to the scene
// object, while the protocol can reuse a slot only at the next generation.
export class PhysicsBridge {
  #identity;
  #diagnose;
  #tick;
  #hz;
  #completed = -1;
  #bySlot = new Map();
  #free = [];
  #commands = [];
  #simulation;
  #retired = [];
  #gravity;
  #characters = 0;
  #byId = new Map();
  #bridge = { calls: 0, bytes: 0 };

  constructor({ gravity, identity = new ObjectIds(), diagnose, tick, hz }) {
    this.#identity = identity;
    this.#diagnose = diagnose;
    this.#tick = tick;
    this.#hz = hz;
    // The writer and submission API stays with the fixed-step scheduler.
    const world = this;
    this.api = Object.freeze({
      get tick() {
        return world.#completed;
      },
      get size() {
        return world.#byId.size;
      },
      get bridge() {
        return { ...world.#bridge };
      },
      get: (value) => this.#lookup(value)?.body,
      attach: this.attach.bind(this),
      character: this.character.bind(this),
      kinematic: this.kinematic.bind(this),
      raycast: this.raycast.bind(this),
      sweepSphere: this.sweepSphere.bind(this),
      overlapSphere: this.overlapSphere.bind(this),
    });
    if (!finite(gravity) || gravity > 0) throw new RangeError('Expected gravity <= 0');
    this.#gravity = gravity;
    this.#commands.push(8, 0, 0, 0, gravity, 0, 0, 0, 0);
  }

  #live() {
    if (!this.#identity) throw Error('Physics disposed');
  }

  #lookup(value) {
    this.#live();
    return this.#byId.get(typeof value === 'number' ? value : this.#identity.get(value));
  }

  #release(state) {
    releasePosition(state.body.object, state.body);
    state.pending = state.support = state.onEnter = state.onExit = null;
  }

  dispose() {
    if (!this.#identity) return;
    for (const state of this.#byId.values()) this.#release(state);
    this.#bySlot.clear();
    this.#byId.clear();
    this.#commands = [];
    this.#retired = [];
    this.#free = [];
    this.#characters = 0;
    // The game owns and disposes the shared simulation and identity.
    this.#identity = this.#simulation = this.#tick = this.#diagnose = undefined;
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
    this.#live();
    if (typeof includeSensors !== 'boolean') throw new TypeError('Expected boolean includeSensors');
    // JS bitwise expressions involving layer 31 produce signed int32 values.
    if (!Number.isInteger(mask) || mask < -0x80000000 || mask > 0xffffffff)
      throw new RangeError('Expected a 32-bit query mask');
    const overlap = method === 'overlapSphere';
    header.push(+includeSensors);
    if (radius) header.push(radius);
    header.push(mask & 0xffff, mask >>> 16);
    const skip = this.#retired.slice();
    if (exclude !== undefined) {
      const state = this.#byId.get(exclude?.id);
      if (!state || state.body !== exclude)
        throw new Error('TIDE_STALE_HANDLE: invalid query exclusion');
      skip.push(state.slot, state.generation);
    }
    if (!this.#simulation) return null;
    const input = new Float32Array([PHYSICS_VERSION, ...header, ...skip]);
    if (!this.#simulation[method])
      throw new Error(
        (overlap ? 'TIDE_MISSING_OVERLAP' : 'TIDE_MISSING_SWEEP') +
          ': rebuild the Tide3D game host',
      );
    const result = this.#simulation[method](input);
    if (
      !(result instanceof Float32Array) ||
      result[0] !== PHYSICS_VERSION ||
      (overlap ? result.length % 2 !== 1 : result.length !== 1 && result.length !== 10)
    )
      throw new Error(
        (overlap ? 'TIDE_INVALID_OVERLAP' : 'TIDE_INVALID_RAY') + ': mismatched query output',
      );
    this.#bridge.calls++;
    this.#bridge.bytes += input.byteLength + result.byteLength;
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
    this.#live();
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
      if (callback !== undefined && (type !== 'sensor' || typeof callback !== 'function'))
        throw new TypeError('onEnter and onExit must be functions on a sensor');
    }
    if (!Number.isInteger(collisionLayer) || collisionLayer < 0 || collisionLayer > 31)
      throw new RangeError('Expected collisionLayer from 0 to 31');
    if (
      !Number.isInteger(collisionMask) ||
      collisionMask < -0x80000000 ||
      collisionMask > 0xffffffff
    )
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
    if (this.#lookup(object)) throw new Error('Object already has a body');
    if (!size && object.geometry?.type !== 'BoxGeometry')
      throw new TypeError('Provide world size [x,y,z] for non-box geometry');
    if (size && (size.length !== 3 || !size.every((x) => finite(x) && x > 0)))
      throw new RangeError('Expected positive box dimensions');
    // Check before reserving a protocol slot or queueing any commands.
    checkPosition(object);
    const position = object.getWorldPosition(new Vector3());
    const id = this.#identity.id(object);
    const [slot, generation] = this.#free.pop() ?? [this.#bySlot.size + 1, 1];
    const state = {
      slot,
      generation,
      size: size?.slice(),
      onEnter,
      onExit,
      pending: [kind, slot, generation, 0, 0, 0, 0, 0, 0],
      position,
      velocity: new Vector3(),
      local: null,
    };

    if (collisionLayer || collisionMask >>> 0 !== 0xffffffff || collisionYaw)
      state.pending.push(
        18,
        slot,
        generation,
        collisionLayer,
        collisionMask & 0xffff,
        collisionMask >>> 16,
        collisionYaw,
        0,
        0,
      );
    if (mass !== 1 || friction || restitution)
      state.pending.push(19, slot, generation, mass, friction, restitution, 0, 0, 0);
    if (queryLayer || queryYaw !== collisionYaw)
      state.pending.push(17, slot, generation, queryLayer, queryYaw, 0, 0, 0, 0);
    const current = () => {
      if (this.#bySlot.get(slot) !== state) {
        this.#diagnose?.(
          'TIDE_STALE_HANDLE',
          id,
          { slot, generation },
          'Use the current body returned by attach().',
        );
        throw new Error('TIDE_STALE_HANDLE: released body ' + id);
      }
      return state;
    };
    const command = (op, x = 0, y = 0, z = 0) => {
      current();
      if ((op === 4 || op === 5) && type !== 'dynamic' && !character)
        throw new Error('Velocity and impulses require a dynamic body');
      if (![x, y, z].every(finite)) throw new RangeError('Expected finite motion values');
      (state.pending ?? this.#commands).push(op, slot, generation, x, y, z, 0, 0, 0);
    };
    if (character) this.#characters++;
    const api = {
      id,
      object,
      type,
      get worldPosition() {
        return current().position.toArray();
      },
      get velocity() {
        return current().velocity.toArray();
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
          current();
          if (!state.grounded || state.jumpTick === this.#tick() || !jumpHeight || !this.#gravity)
            return false;
          // Semi-implicit Euler applies gravity before the first displacement.
          const impulse =
            Math.sqrt(-2 * this.#gravity * jumpHeight) - this.#gravity / (2 * this.#hz);
          command(5, 0, impulse, 0);
          state.jumpTick = this.#tick();
          return true;
        },
      }),
      destroy: () => {
        current();
        // A cancelled, unpublished attachment has no Rust identity yet.
        // Drop all of its commands together, even if its transform is invalid.
        if (state.pending) {
          this.#free.push([slot, generation]);
        } else {
          command(7);
          this.#retired.push(slot, generation);
          this.#free.push([slot, generation + 1]);
        }
        if (character) this.#characters--;
        this.#release(state);
        this.#byId.delete(id);
        this.#bySlot.delete(slot);
      },
    };
    if (character) {
      Object.defineProperties(api, {
        grounded: { enumerable: true, get: () => current().grounded ?? false },
        support: { enumerable: true, get: () => current().support ?? null },
      });
    }
    state.body = Object.freeze(api);
    claimPosition(object, state.body);
    this.#byId.set(id, state);
    this.#bySlot.set(slot, state);
    return state.body;
  }

  // Capture the last script transform on the tick that takes ownership.
  #create(state) {
    const { object } = state.body;
    object.getWorldPosition(state.position);
    let size = state.size;
    if (!size) {
      const g = object.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      size = g.boundingBox
        .clone()
        .applyMatrix4(object.matrixWorld)
        .getSize(new Vector3())
        .toArray();
    }
    if (
      !state.position.toArray().every(finite) ||
      !size.every((x) => finite(x) && Math.fround(x / 2) > 0)
    )
      throw new RangeError('Expected finite world position and positive box dimensions');
    state.pending.splice(3, 6, ...state.position.toArray(), ...size);
  }

  // Rust owns translation in world space. Restore parents before children,
  // even when the scene was reparented or the handles were created out of order.
  sync() {
    this.#live();
    const done = new Set();
    const restore = (state) => {
      if (!state.local || done.has(state)) return;
      done.add(state);
      const { object, id } = state.body;
      for (let p = object.parent; p; p = p.parent) {
        const parent = this.#byId.get(this.#identity.get(p));
        if (parent) restore(parent);
      }
      if (!object.position.equals(state.local)) {
        this.#diagnose(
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
    for (const state of this.#byId.values()) restore(state);
  }

  #state(slot, generation) {
    const state = this.#bySlot.get(slot);
    if (!state || state.generation !== generation)
      throw new Error('TIDE_STALE_HANDLE in simulation output');
    return state;
  }

  submit(simulation, tick) {
    this.#live();
    let size = 2 + this.#commands.length;
    for (const state of this.#byId.values()) {
      if (state.pending) size += state.pending.length;
    }
    const input = new Float32Array(size);
    input[0] = PHYSICS_VERSION;
    input[1] = tick;
    input.set(this.#commands, 2);
    // Retire old generations before reusing slots. Preserve per-body order.
    let offset = 2 + this.#commands.length;
    if (offset < size)
      for (const state of this.#byId.values()) {
        if (!state.pending) continue;
        this.#create(state);
        input.set(state.pending, offset);
        offset += state.pending.length;
      }
    const result = simulation.submit(input);
    const [version, step, count, eventCount] = result;
    if (
      !(result instanceof Float32Array) ||
      version !== PHYSICS_VERSION ||
      tick !== step ||
      count !== this.#bySlot.size ||
      result.length !== 4 + 9 * count + 5 * eventCount
    )
      throw new Error('TIDE_INVALID_BATCH: mismatched simulation output');
    this.#simulation = simulation;
    this.#retired.length = 0;
    this.#commands.length = 0;
    this.#bridge.calls++;
    this.#bridge.bytes += input.byteLength + result.byteLength;
    let i = 4;
    for (; i < 4 + 9 * count; i += 9) {
      const state = this.#state(result[i], result[i + 1]);
      state.pending = null;
      state.position.fromArray(result, i + 3);
      state.velocity.fromArray(result, i + 6);
      state.local ??= state.body.object.position.clone();
    }
    if (this.#characters) {
      const poses = simulation.characterStates();
      if (
        !(poses instanceof Float32Array) ||
        poses[0] !== PHYSICS_VERSION ||
        poses[1] !== tick ||
        poses[2] !== this.#characters ||
        poses.length !== 3 + 5 * this.#characters
      )
        throw new Error('TIDE_INVALID_BATCH: mismatched character states');
      this.#bridge.calls++;
      this.#bridge.bytes += poses.byteLength;
      for (let j = 3; j < poses.length; j += 5) {
        const state = this.#state(poses[j], poses[j + 1]);
        state.grounded = poses[j + 2] === 1;
        state.support = poses[j + 3] ? this.#state(poses[j + 3], poses[j + 4]).body : null;
      }
    }
    this.sync();
    // Resolve the whole batch before user callbacks can retire any handle.
    const events = [];
    for (; i < result.length; i += 5) {
      const a = this.#state(result[i + 1], result[i + 2]).body;
      const b = this.#state(result[i + 3], result[i + 4]).body;
      events.push([result[i], a, b]);
    }
    this.#completed = tick;
    return events;
  }

  describe(object) {
    const state = this.#lookup(object);
    if (!state) return;
    const { body, slot, generation } = state;
    return { type: body.type, slot, generation, velocity: body.velocity };
  }

  dispatch(batch, events) {
    this.#live();
    for (const [kind, actor, other] of batch) {
      // A previous callback may have unloaded a level and reused these
      // objects or slots. Never send an old event to a new attachment.
      const state = this.#byId.get(other.id);
      if (state?.body !== other || this.#byId.get(actor.id)?.body !== actor) continue;
      const type = physicsEvents[kind];
      if (!type) throw new Error('TIDE_INVALID_BATCH: unknown physics event');
      events.push({ tick: this.#completed, type, a: actor.id, b: other.id });
      if (type === 'sensorEnter') state.onEnter?.(actor);
      if (type === 'sensorExit') state.onExit?.(actor);
    }
  }
}
