import { GridNavigator, clear } from './navigator.js';

const controls = new WeakMap();
export function getNPC(object) {
  return controls.get(object);
}

const text = (s) => typeof s === 'string' && s.trim();
const positive = (n) => Number.isFinite(n) && n > 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export function addNPC(level, id, object, options) {
  return level.use('npc:' + id, (scope) => new NPC(scope, id, object, options));
}

// Patrol and custom behaviours share one level-owned navigator. A controller
// has no knowledge of a particular interaction, reward or combat model.
class NPC {
  #grid;
  #origin;
  #scale;
  #radius;
  #waypoints;
  #lines;
  #route;
  #goal;
  #active;
  #notify;
  #waypoint = 0;
  #line = -1;
  #home;
  #live = true;
  #mayMove = false;

  constructor(
    level,
    id,
    object,
    {
      name = id,
      grid,
      origin = [0, 0],
      cellSize = 1,
      speed = 2,
      patrol = [],
      radius = 2,
      dialogue = [],
      behavior,
      tags = [],
      enabled = () => true,
      onEvent = () => {},
      persist = true,
      ...extra
    } = {},
  ) {
    this.id = id;
    this.name = name;
    this.object = object;
    const invalid = (part) => {
      throw TypeError('Invalid NPC "' + id + '": ' + part);
    };
    if (
      !object?.isObject3D ||
      controls.has(object) ||
      (object.parent && object.parent !== level.root)
    )
      invalid('expected a free Object3D in the level root');
    if (
      !text(name) ||
      !positive(radius) ||
      typeof enabled !== 'function' ||
      typeof onEvent !== 'function' ||
      !Array.isArray(tags) ||
      !Array.isArray(dialogue) ||
      !dialogue.every(text)
    )
      invalid('name, radius, tags, dialogue or callbacks');
    if (Object.keys(extra).length) invalid('unknown options: ' + Object.keys(extra).join(', '));
    if (behavior !== undefined && typeof behavior !== 'function')
      invalid('expected a behavior factory');
    if (!grid?.isBlocked || !Array.isArray(origin)) invalid('expected a NavGrid and local origin');
    this.#grid = grid;
    this.#origin = [...origin];
    this.#scale = cellSize;
    this.#radius = radius;
    this.#lines = [...dialogue];
    this.#active = enabled;
    this.#notify = onEvent;
    this.#route = new GridNavigator(object, grid, { origin, cellSize, speed });
    this.#home = [object.position.x, object.position.z];
    const validPoint = (p) =>
      Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && this.#cell(...p);
    if (!validPoint(this.#home) || !Array.isArray(patrol) || !patrol.every(validPoint))
      invalid('spawn or patrol outside the grid');
    this.#waypoints = patrol.map((p) => [...p]);
    level.register(id, object, ['npc', ...tags]);
    level.actor(object);
    controls.set(object, this);
    level.onLeave(() => {
      this.#live = false;
      this.#route.stop();
      controls.delete(object);
      this.behavior?.dispose?.();
    });
    this.behavior = behavior?.({
      root: level.root,
      object,
      cellSize,
      home: Object.freeze(this.#home),
      active: () => this.#live && this.#active(),
      inBounds: (point) => !!validPoint(point),
      near: (a, b, r) => this.#near(a, b, r),
      move: (point, delta) => {
        if (!this.#mayMove || !this.#live)
          throw Error('NPC movement requires one command during a fixed step');
        this.#mayMove = false;
        return this.#walk(point, delta);
      },
      stop: () => this.#stop(),
    });
    const task = this.behavior;
    if (behavior) {
      if (!text(task?.kind) || (task.save === undefined) !== (task.restore === undefined))
        invalid('expected a named behavior with matching save and restore hooks');
      for (const key of ['step', 'interact', 'pause', 'save', 'restore', 'inspect', 'dispose'])
        if (task[key] !== undefined && typeof task[key] !== 'function')
          invalid('invalid behavior hook ' + key);
    }
    level.inspect(() => this.snapshot());
    if (persist)
      level.persist({
        save: () => this.#save(),
        restore: (data) => {
          try {
            this.#restore(data);
          } catch (cause) {
            const error = new Error('Cannot restore NPC "' + id + '": ' + cause.message, { cause });
            error.code = 'TIDE_NPC_SAVE';
            error.entityId = id;
            throw error;
          }
        },
      });
    level.onTick(({ delta }) => this.#step(delta));
  }

  get lastLine() {
    return this.#line >= 0 && this.#line === this.#lines.length - 1;
  }
  get line() {
    return this.#lines[this.#line] ?? null;
  }
  get state() {
    if (this.#line >= 0) return 'dialogue';
    if (this.#route.status === 'blocked') return 'blocked';
    return this.behavior?.state ?? (this.#waypoints.length ? 'patrol' : 'idle');
  }
  snapshot() {
    return {
      id: this.id,
      name: this.name,
      state: this.state,
      line: this.line,
      waypoint: this.#waypoint,
      behavior: this.behavior
        ? {
            ...this.behavior.inspect?.(),
            kind: this.behavior.kind,
          }
        : null,
    };
  }
  #cell(x, z) {
    const i = Math.round((x - this.#origin[0]) / this.#scale);
    const j = Math.round((z - this.#origin[1]) / this.#scale);
    return i >= 0 && i < this.#grid.width && j >= 0 && j < this.#grid.height ? [i, j] : null;
  }
  #near(a, b, radius) {
    if (a.parent !== b.parent || distance(a.position, b.position) > radius) return false;
    const start = this.#cell(a.position.x, a.position.z),
      end = this.#cell(b.position.x, b.position.z);
    return !!(start && end && clear(this.#grid, start, end));
  }
  canTalk(player) {
    return (
      this.#live &&
      this.#active() &&
      this.behavior?.interaction !== 'disabled' &&
      (typeof this.behavior?.interact === 'function' || this.#lines.length > 0) &&
      this.#near(player, this.object, this.#radius)
    );
  }
  talk(player) {
    if (!this.canTalk(player)) return false;
    if (this.behavior?.interaction !== 'immediate' && this.#line + 1 < this.#lines.length) {
      this.#line++;
      this.#notify({ type: 'talk' });
      return true;
    }
    this.cancel();
    this.behavior?.interact?.(player);
    return true;
  }
  cancel() {
    this.#line = -1;
  }
  #stop() {
    this.#route.stop();
    this.#goal = null;
  }
  #walk([x, z], delta) {
    const cell = this.#cell(x, z);
    if (!cell) {
      this.#stop();
      return false;
    }
    if (!this.#goal || this.#goal[0] !== cell[0] || this.#goal[1] !== cell[1]) {
      this.#route.moveTo(x, z);
      this.#goal = cell;
    }
    const position = this.object.position;
    const px = position.x,
      pz = position.z;
    const status = this.#route.update(delta);
    if (position.x !== px || position.z !== pz)
      this.object.rotation.y = Math.atan2(position.x - px, position.z - pz);
    if (status === 'arrived') this.#stop();
    return status === 'arrived';
  }
  #step(delta) {
    if (!this.#active() || this.line !== null) {
      this.behavior?.pause?.();
      return;
    }
    if (this.behavior?.step) {
      this.#mayMove = true;
      try {
        // A behavior that already moved owns this tick, even if it forgot
        // to return true. Patrol must never consume the same delta again.
        if (this.behavior.step(delta) || !this.#mayMove || !this.#live) return;
      } finally {
        this.#mayMove = false;
      }
    }
    if (this.#waypoints.length && this.#walk(this.#waypoints[this.#waypoint], delta))
      this.#waypoint = (this.#waypoint + 1) % this.#waypoints.length;
  }

  #save() {
    const { x, z } = this.object.position;
    return {
      version: 2,
      position: [x, z],
      heading: this.object.rotation.y,
      waypoint: this.#waypoint,
      line: this.#line,
      behavior: this.behavior
        ? {
            kind: this.behavior.kind,
            data: this.behavior.save?.() ?? null,
          }
        : null,
    };
  }
  #restore(s) {
    const bad = () => {
      throw RangeError('Invalid NPC checkpoint for "' + this.id + '"');
    };
    if (
      s?.version !== 2 ||
      !Array.isArray(s.position) ||
      s.position.length !== 2 ||
      !s.position.every(Number.isFinite) ||
      !this.#cell(...s.position) ||
      !Number.isFinite(s.heading) ||
      !Number.isInteger(s.waypoint) ||
      s.waypoint < 0 ||
      s.waypoint >= Math.max(1, this.#waypoints.length) ||
      !Number.isInteger(s.line) ||
      s.line < -1 ||
      s.line >= this.#lines.length ||
      (this.behavior ? s.behavior?.kind !== this.behavior.kind : s.behavior !== null)
    )
      bad();
    if (this.behavior) {
      if (this.behavior.restore) this.behavior.restore(s.behavior.data);
      else if (s.behavior.data !== null) bad();
      if (s.line >= 0 && ['immediate', 'disabled'].includes(this.behavior.interaction)) bad();
    }
    this.#waypoint = s.waypoint;
    this.#line = s.line;
    this.object.position.x = s.position[0];
    this.object.position.z = s.position[1];
    this.object.rotation.y = s.heading;
  }
}
