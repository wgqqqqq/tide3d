import { Group } from '@tide3d/three';
import { GameAssets } from './gameplay.js';

// Builders are synchronous. Preload async resources through game.assets before go().
class Level {
  #game;
  #cleanups = [];
  assets = new GameAssets();
  root = new Group();
  constructor(game, name) {
    this.#game = game;
    this.name = name;
    this.root.name = name;
  }
  #live() {
    if (!this.#cleanups) throw Error('Inactive level ' + this.name);
  }
  add(...objects) {
    this.#live();
    this.root.add(...objects);
    return this;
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
    const stop = this.#game.onTick(callback);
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
    this.assets.clear();
    this.root.removeFromParent();
    this.root.clear();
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
