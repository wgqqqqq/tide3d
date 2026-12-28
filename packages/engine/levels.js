import { Group } from '@tide3d/three';
import { GameAssets } from './gameplay.js';

function key(value, kind) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value)
    throw TypeError('Expected a non-empty ' + kind + ' without surrounding whitespace');
  return value;
}

// Builders are synchronous. Preload async resources through game.assets before go().
class Level {
  #game;
  #cleanups = [];
  #objects = new Map();
  #tags = new Map();
  assets = new GameAssets();
  root = new Group();
  constructor(game, name) {
    this.#game = game;
    this.name = name;
    this.root.name = name;
    // Put teardown in the same LIFO stack as user hooks. A throwing
    // resource disposer must not prevent detaching the scene.
    this.onLeave(() => this.root.clear());
    this.onLeave(() => this.root.removeFromParent());
    this.onLeave(() => this.assets.clear());
  }
  #live() {
    if (!this.#cleanups) throw Error('Inactive level ' + this.name);
  }
  add(...objects) {
    this.#live();
    this.root.add(...objects);
    return this;
  }
  // Names and parentage can change independently of gameplay identity.
  register(id, object, tags = []) {
    this.#live();
    key(id, 'object ID');
    if (this.#objects.has(id))
      throw Error('Duplicate object ID "' + id + '" in level "' + this.name + '"');
    if (!object?.isObject3D) throw TypeError('Expected an Object3D for "' + id + '"');
    if (!Array.isArray(tags)) throw TypeError('Expected an array of tags for "' + id + '"');
    for (const tag of tags) key(tag, 'tag');
    this.#objects.set(id, object);
    for (const tag of tags) {
      if (!this.#tags.has(tag)) this.#tags.set(tag, new Set());
      this.#tags.get(tag).add(object);
    }
    return object;
  }
  find(id) {
    return this.#objects.get(key(id, 'object ID'));
  }
  query(tag) {
    return Array.from(this.#tags.get(key(tag, 'tag')) ?? []);
  }
  // Build the reverse index only for inspection. IDs need not match Object3D.name.
  objectIndex() {
    const index = new Map();
    for (const [id, node] of this.#objects) {
      if (!index.has(node)) index.set(node, { gameIds: [], tags: [] });
      index.get(node).gameIds.push(id);
    }
    for (const [tag, nodes] of this.#tags) {
      for (const node of nodes) index.get(node).tags.push(tag);
    }
    return index;
  }
  actor(object, options) {
    this.#live();
    if (!object?.isObject3D || object === this.root || object.isScene)
      throw TypeError('Expected an actor Object3D');
    if (object.parent) {
      let current = object.parent;
      while (current && current !== this.root) current = current.parent;
      if (!current) throw Error('Actor already belongs to a different scene or level');
    }
    const actor = this.#game.actors.add(object, options);
    this.onLeave(() => actor.remove());
    if (!object.parent) this.root.add(object);
    return actor;
  }
  onInput(action, callback) {
    this.#live();
    if (typeof callback !== 'function') throw TypeError('Expected an input callback');
    // Keep subscriptions distinct even when two levels use the same function.
    const stop = this.#game.input.on(action, (event) => callback(event));
    this.onLeave(stop);
    return stop;
  }
  onLeave(cleanup) {
    this.#live();
    if (typeof cleanup !== 'function') throw TypeError('Expected a cleanup function');
    this.#cleanups.push(cleanup);
  }
  // Explicit ownership prevents disposal of shared materials used by another level.
  own(resource) {
    if (typeof resource?.dispose !== 'function') throw TypeError('Expected a disposable resource');
    this.onLeave(() => resource.dispose());
    return resource;
  }
  onTick(callback) {
    this.#live();
    if (typeof callback !== 'function') throw TypeError('Expected a tick callback');
    const stop = this.#game.onTick((step) => callback(step));
    this.onLeave(stop);
    return stop;
  }
  body(object, options) {
    this.#live();
    const physics = this.#game.physics;
    const body = physics.attach(object, options);
    this.onLeave(() => {
      if (physics.byObject.get(object)?.body === body) body.destroy();
    });
    return body;
  }
  dispose() {
    const list = this.#cleanups;
    if (!list) return;
    this.#cleanups = null;
    const errors = [];
    for (const cleanup of list.reverse()) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    this.#objects.clear();
    this.#tags.clear();
    if (errors.length) throw new AggregateError(errors, 'Level cleanup failed');
  }
}

export class Levels {
  #game;
  #builders = new Map();
  #active;
  #switching = false;
  constructor(game) {
    this.#game = game;
  }
  get current() {
    return this.#active?.name;
  }
  find(id) {
    return this.#active?.find(id);
  }
  query(tag) {
    return this.#active?.query(tag) ?? [];
  }
  objectIndex() {
    return this.#active?.objectIndex() ?? new Map();
  }
  add(name, build) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      this.#builders.has(name) ||
      typeof build !== 'function'
    )
      throw TypeError('Expected a unique level name and a builder');
    this.#builders.set(name, build);
    return this;
  }
  go(name) {
    const build = this.#builders.get(name);
    if (!build) throw RangeError('Unknown level ' + name);
    if (this.#switching) throw Error('Nested level transition');
    this.#switching = true;
    const level = new Level(this.#game, name);
    try {
      const result = build(level);
      if (typeof result?.then === 'function') {
        result.catch?.(() => {});
        throw TypeError('Preload asynchronous resources before entering a level');
      }
      if (typeof result === 'function') level.onLeave(result);
      const previous = this.#active;
      this.#active = level;
      this.#game.scene.add(level.root);
      previous?.dispose();
    } catch (error) {
      if (this.#active !== level) level.dispose();
      throw error;
    } finally {
      this.#switching = false;
    }
  }
  clear() {
    if (this.#switching) throw Error('Nested level transition');
    const old = this.#active;
    this.#active = undefined;
    this.#switching = true;
    try {
      old?.dispose();
    } finally {
      this.#switching = false;
    }
  }
}
