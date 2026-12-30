import { Vector3 } from '@tide3d/three';
import { cameraStep } from './scheduler.js';
import { ownsPosition } from './position-owner.js';

const pair = (v) =>
  Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
// Level builders run before the previous level retires. Only the latest
// uncommitted camera placement can roll back if a builder throws.
const previews = new WeakMap();

export class ThirdPersonController {
  #game;
  #body;
  #options;
  #target = new Vector3();
  #turn = new Vector3();
  #lookTick;
  #enabled = true;
  #yaw;
  #height;
  #moving = false;
  #sprinting = false;
  #occluded = false;
  #detach;
  #pending;
  #lock;
  // A borrowed camera must never retain an entire game through the preview.
  #previewOwner = Symbol();

  constructor(
    game,
    body,
    {
      yaw = 0,
      distance = 5.15,
      height = 2.25,
      aimHeight = 0.32,
      lookAhead = 3.1,
      heightRange = [Math.min(height, 0.35), Math.max(height, 5)],
      sensitivity = [5, 6],
      sprintMultiplier = 1.65,
      occlusion = true,
      cameraRadius = 0,
      clearance = 0.2,
    } = {},
  ) {
    if (body?.type !== 'character' || game?.physics?.get(body.object) !== body)
      throw TypeError('Expected a live character from this game');
    if (
      ![yaw, distance, height, aimHeight, lookAhead, sprintMultiplier, clearance].every(
        Number.isFinite,
      ) ||
      distance <= 0 ||
      lookAhead < 0 ||
      sprintMultiplier < 1 ||
      clearance < 0 ||
      !pair(heightRange) ||
      height < heightRange[0] ||
      height > heightRange[1] ||
      !pair(sensitivity)
    )
      throw RangeError(
        'Expected finite camera settings, height within range and sprintMultiplier >= 1',
      );
    if (typeof occlusion !== 'boolean') throw TypeError('Expected a boolean occlusion flag');
    if (!Number.isFinite(cameraRadius) || cameraRadius < 0)
      throw RangeError('Expected a finite nonnegative cameraRadius');
    this.#game = game;
    this.#body = body;
    this.#options = {
      yaw,
      distance,
      height,
      aimHeight,
      lookAhead,
      sprintMultiplier,
      occlusion,
      cameraRadius,
      clearance,
      heightRange: [...heightRange],
      sensitivity: [...sensitivity],
    };
    const camera = game.camera;
    const previous = {
      owner: this.#previewOwner,
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
    };
    // A level may still be under construction. Its predecessor's capsule and
    // walls belong to the last physics snapshot until the transition commits.
    this.#yaw = yaw;
    this.#height = height;
    this.#lookTick = game.tick;
    this.#follow(body.worldPosition, undefined, false);
    previous.placedPosition = camera.position.clone();
    previous.placedQuaternion = camera.quaternion.clone();
    previews.set(camera, previous);
    // Only the input phase queues movement. Presentation uses the pose
    // published by the current step, including support/platform motion.
    this.#detach = game[cameraStep](({ tick }) => {
      // Never apply an abandoned look command from a failed observer.
      const pending = this.#pending === tick;
      const target = this.#lock;
      this.#pending = undefined;
      this.#lock = undefined;
      if (pending && this.#enabled && game.physics.get(body.object) === body) this.#present(target);
    });
  }

  get yaw() {
    return this.#yaw;
  }
  get height() {
    return this.#height;
  }
  get moving() {
    return this.#moving;
  }
  get sprinting() {
    return this.#sprinting;
  }
  get occluded() {
    return this.#occluded;
  }
  get enabled() {
    return this.#enabled;
  }
  set enabled(value) {
    this.#live();
    if (typeof value !== 'boolean') throw TypeError('Expected a boolean enabled flag');
    if (this.#enabled === value) return;
    if (!value) {
      this.#body.walk([0, 0]);
      this.#pending = undefined;
      this.#lock = undefined;
    }
    this.#moving = this.#sprinting = false;
    this.#enabled = value;
  }

  #live() {
    if (!this.#game) throw Error('ThirdPersonController has been disposed');
    if (this.#game.physics.get(this.#body.object) !== this.#body)
      throw Error('TIDE_STALE_HANDLE: released character');
  }

  recenter() {
    this.#live();
    if (!this.#enabled) return this;
    this.#yaw = this.#options.yaw;
    this.#height = this.#options.height;
    this.#lookTick = this.#game.tick;
    this.#queueView();
    return this;
  }

  update({ axis, sprint = false, face, lockOn, filter } = {}) {
    this.#live();
    if (!this.#enabled) return this;
    const { input, tick } = this.#game;
    const { sensitivity, heightRange, sprintMultiplier } = this.#options;
    axis ??= input.axis();
    if (
      !pair(axis) ||
      typeof sprint !== 'boolean' ||
      (filter !== undefined && typeof filter !== 'function')
    )
      throw TypeError('Expected an XZ axis, boolean sprint and optional movement filter');

    const position = this.#body.worldPosition;
    const [x, y, z] = position;
    const target = lockOn ?? face;
    if (target !== undefined && target !== false) {
      if (target?.isObject3D) target.getWorldPosition(this.#target);
      else if (target?.isVector3) this.#target.copy(target);
      else throw TypeError('Expected a face or lockOn Object3D or Vector3');
      if (!this.#target.toArray().every(Number.isFinite))
        throw RangeError('Expected a finite target position');
    }

    // Read the drag once, even if a reset or second update occurs in this tick.
    const [dx, dy] = tick === this.#lookTick || lockOn ? [0, 0] : input.look();
    let yaw = this.#yaw - dx * sensitivity[0];
    const height = Math.max(
      heightRange[0],
      Math.min(heightRange[1], this.#height + dy * sensitivity[1]),
    );
    const facing = target && Math.hypot(this.#target.x - x, this.#target.z - z) > 1e-8;
    if (lockOn && facing) yaw = Math.atan2(x - this.#target.x, z - this.#target.z);

    const s = Math.sin(yaw),
      c = Math.cos(yaw);
    let vx = axis[0] * c + axis[1] * s,
      vz = axis[1] * c - axis[0] * s;
    if (filter) {
      const filtered = filter(vx, vz);
      if (!pair(filtered))
        throw TypeError('Expected the movement filter to return a finite XZ pair');
      [vx, vz] = filtered;
      // User code may have switched levels or paused during the callback.
      if (!this.#enabled) return this;
      this.#live();
    }
    const moving = Math.hypot(vx, vz) > 1e-10;
    this.#body.walk(moving ? [vx, vz] : [0, 0], sprint ? sprintMultiplier : 1);
    if (facing || (target === undefined && moving)) {
      // Turn only the upright visual root. Keep Euler X and Z available to the game.
      const actor = this.#body.object;
      const turn = this.#turn.set(
        facing ? this.#target.x : x + vx,
        y,
        facing ? this.#target.z : z + vz,
      );
      actor.parent?.worldToLocal(turn);
      turn.sub(actor.position);
      actor.rotation.y = Math.atan2(turn.x, turn.z);
    }

    this.#moving = moving;
    this.#sprinting = sprint && moving;
    this.#lookTick = tick;
    this.#yaw = yaw;
    this.#height = height;
    this.#queueView(lockOn && facing ? lockOn : undefined);
    previews.delete(this.#game.camera);
    return this;
  }

  #queueView(target) {
    const { tick, physics } = this.#game;
    if (tick > 0 && physics.tick < tick) {
      this.#pending = tick;
      this.#lock = target;
    } else {
      this.#pending = undefined;
      this.#lock = undefined;
      this.#present(target);
    }
  }

  #present(target) {
    // A lock-on Object3D can itself have moved in this step.
    const aim = target?.isObject3D ? target.getWorldPosition(this.#target) : target;
    this.#follow(this.#body.worldPosition, aim);
  }

  #follow([x, y, z], target, probe = true) {
    const { camera, physics } = this.#game;
    const { distance, aimHeight, lookAhead, occlusion, cameraRadius, clearance } = this.#options;
    const s = Math.sin(this.#yaw),
      c = Math.cos(this.#yaw);
    const rise = this.#height - aimHeight;
    const length = Math.hypot(distance, rise);
    let hit;
    if (probe && occlusion) {
      const origin = [x, y + aimHeight, z];
      const direction = [s * distance, rise, c * distance];
      const options = { maxDistance: length, exclude: this.#body };
      hit =
        cameraRadius > 0
          ? physics.sweepSphere(origin, cameraRadius, direction, options)
          : physics.raycast(origin, direction, options);
    }
    this.#occluded = !!hit;
    const fraction = hit ? Math.max(0, hit.distance - clearance) / length : 1;
    // Shorten the arm along the ray without changing the free camera's pitch.
    const cx = x + s * distance * fraction;
    const cy = y + aimHeight + rise * fraction;
    const cz = z + c * distance * fraction;
    camera.position.set(cx, cy, cz);
    camera.parent?.worldToLocal(camera.position);
    if (target) camera.lookAt(target);
    else camera.lookAt(cx - s * (distance + lookAhead), cy - rise, cz - c * (distance + lookAhead));
  }

  dispose() {
    if (!this.#game) return;
    this.#detach();
    this.#detach = this.#lock = undefined;
    this.#pending = undefined;
    const { camera } = this.#game;
    const body = this.#body;
    const moving = this.#moving;
    this.#enabled = this.#moving = this.#sprinting = false;
    this.#game = this.#body = undefined;
    // A standalone controller can outlive the host. A retired character
    // owns neither the preview nor any pending steering for its replacement.
    const live = ownsPosition(body.object, body);
    const preview = previews.get(camera);
    if (preview?.owner === this.#previewOwner) {
      previews.delete(camera);
      // A different level may already have placed the shared camera itself.
      if (
        live &&
        camera.position.equals(preview.placedPosition) &&
        camera.quaternion.equals(preview.placedQuaternion)
      ) {
        camera.position.copy(preview.position);
        camera.quaternion.copy(preview.quaternion);
      }
    }
    if (moving && live) body.walk([0, 0]);
  }
}
