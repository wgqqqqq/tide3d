import { ObjectIds } from './identity.js';
import { Resource, disposeAll } from './resource.js';
import { mountWorld } from './level-world.js';
import { DetailLevels } from './detail.js';
import { Group } from '@tide3d/three';
import { GameAssets } from './gameplay.js';
import { Progress, copyState } from './progress.js';
import { inspectGroup, levelHost, levelTransition, physicsReady, sceneScope } from './lifecycle.js';

function own(scope, resource) {
  if (typeof resource?.dispose !== 'function') throw TypeError('Expected a disposable resource');
  const owner = new Resource(resource, (value) => value.dispose());
  scope.onLeave(() => owner.dispose());
  return resource;
}

function forget(cleanups, callback) {
  const i = cleanups?.indexOf(callback) ?? -1;
  if (i !== -1) cleanups.splice(i, 1);
}

function unwind(cleanups, owner) {
  const errors = [];
  for (const cleanup of cleanups.reverse()) {
    try {
      synchronous(cleanup(), 'cleanup', owner);
    } catch (error) {
      errors.push(error);
    }
  }
  return errors;
}

function key(value, kind) {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value)
    throw TypeError('Expected a non-empty ' + kind + ' without surrounding whitespace');
  return value;
}

function synchronous(value, action, id) {
  if (typeof value?.then !== 'function') return value;
  // Observe rejected promises and thenables even when we reject their use.
  Promise.resolve(value).catch(() => {});
  throw TypeError('Expected synchronous ' + action + ' for "' + id + '"');
}

// Saving or leaving from inside a mount must still protect unclaimed keys.
// On failure keep one marker until exit, never a resource, error or callback.
const failedMount = Symbol('failedMount');
function runMount(pending, action) {
  pending.set(action, null);
  try {
    return action();
  } catch (error) {
    if (pending.has(action)) pending.set(failedMount, null);
    throw error;
  } finally {
    pending.delete(action);
  }
}

// A pending load must not pin a retired scene through its mount callback.
// Disposal clears the map. Shared downloads can still finish for other users.
function awaitMount(resource, pending, token, ownScene = false) {
  return Promise.resolve(resource).then(
    (value) => {
      const mount = pending.get(token);
      pending.delete(token);
      if (ownScene) {
        // A successful instance pins shared resources until it is removed.
        // With no active level, or if spawn throws, unload immediately.
        try {
          return mount && runMount(pending, () => mount(value));
        } finally {
          value.dispose();
        }
      }
      if (!mount) return false;
      runMount(pending, () => synchronous(mount(value), 'mount', 'level.whenReady'));
      return true;
    },
    (error) => {
      if (!pending.delete(token)) return ownScene ? undefined : false;
      pending.set(failedMount, null);
      throw error;
    },
  );
}

// Builders are synchronous. Preload required assets before go().
class Level {
  #game;
  #cleanups = [];
  #ready = new Set();
  onReady(callback) {
    this.#live();
    if (typeof callback !== 'function') throw TypeError('Expected a ready callback');
    const once = () => synchronous(callback(), 'ready callback', this.name);
    this.#ready.add(once);
    return () => this.#ready.delete(once);
  }
  [physicsReady]() {
    if (!this.#ready.size) return;
    for (const once of [...this.#ready]) {
      if (this.#ready.delete(once)) runMount(this.#pending, once);
    }
  }
  #scopes = new WeakMap();
  #identity;
  #aliases = new Map();
  #objects = new Map();
  #tags = new Map();
  #saved;
  #writers = new Map();
  #writerVersion = 0;
  #observations = new Map();
  #components = new Map();
  // Level-local readbacks are separate from checkpoints. Custom data lives
  // under components so it cannot overwrite core fields such as tick or seed.
  inspect(id, read) {
    return this[inspectGroup]('components', id, read);
  }
  [inspectGroup](group, id, read) {
    this.#live();
    key(id, 'inspection ID');
    if (typeof read !== 'function') throw TypeError('Expected an inspection callback');
    const entries = this.#observations.get(group) ?? new Map();
    if (entries.has(id)) throw Error('Duplicate inspection ID ' + id);
    const entry = () => read();
    entries.set(id, entry);
    this.#observations.set(group, entries);
    return () => {
      if (entries.get(id) === entry) entries.delete(id);
    };
  }
  gameplay() {
    const state = {};
    for (const [group, entries] of this.#observations) {
      if (!entries.size) continue;
      const rows = Array.from(entries, ([id, read]) => [id, synchronous(read(), 'inspection', id)]);
      state[group] = Object.fromEntries(rows);
    }
    if (state.components) state.components = copyState(state.components);
    return state;
  }
  #pending = new Map();
  assets = new GameAssets();
  root = new Group();
  constructor(game, name, saved, identity) {
    this.#identity = identity;
    saved ??= {};
    // The installed row is owned by Progress. A local detach must not mutate
    // a previously accepted checkpoint (or the row of a failed transition).
    this.#saved = { ...saved };
    this.#game = game;
    this.name = name;
    this.root.name = name;
    // Put teardown in the same LIFO stack as user hooks. A throwing
    // resource disposer must not prevent detaching the scene.
    this.onLeave(() => this.root.clear());
    this.onLeave(() => this.root.removeFromParent());
    this.onLeave(() => this.assets.dispose());
    this.detail = this.own(new DetailLevels());
  }
  [levelHost](...ids) {
    this.#live();
    if (ids.length) key(ids[0], 'component ID');
    return this.#game;
  }
  #live() {
    if (!this.#cleanups) throw Error('Inactive level ' + this.name);
  }
  add(...objects) {
    this.#live();
    this.root.add(...objects);
    return this;
  }
  // Runtime identity is shared with scene queries and physics. Aliases and
  // tags belong to this level, so a staged builder cannot shadow the live one.
  register(id, object, tags = []) {
    this.#live();
    key(id, 'object ID');
    if (this.#aliases.has(id))
      throw Error('Duplicate object ID "' + id + '" in level "' + this.name + '"');
    if (!object?.isObject3D) throw TypeError('Expected an Object3D for "' + id + '"');
    if (!Array.isArray(tags)) throw TypeError('Expected an array of tags for "' + id + '"');
    const labels = new Set(tags);
    for (const tag of labels) key(tag, 'tag');
    const entity = this.#identity.id(object);
    let row = this.#objects.get(entity);
    if (!row) {
      row = { object, names: new Set(), tags: new Map() };
      this.#objects.set(entity, row);
    }
    this.#aliases.set(id, { entity, labels });
    row.names.add(id);
    for (const tag of labels) {
      if (!this.#tags.has(tag)) this.#tags.set(tag, new Set());
      this.#tags.get(tag).add(entity);
      row.tags.set(tag, (row.tags.get(tag) ?? 0) + 1);
    }
    return object;
  }
  #unregister(id) {
    const { entity, labels } = this.#aliases.get(id);
    this.#aliases.delete(id);
    const row = this.#objects.get(entity);
    row.names.delete(id);
    for (const tag of labels) {
      const count = row.tags.get(tag) - 1;
      if (count) row.tags.set(tag, count);
      else {
        row.tags.delete(tag);
        const members = this.#tags.get(tag);
        members.delete(entity);
        if (!members.size) this.#tags.delete(tag);
      }
    }
    if (!row.names.size) this.#objects.delete(entity);
  }
  find(id) {
    const entity = typeof id === 'number' ? id : this.#aliases.get(key(id, 'object ID'))?.entity;
    return this.#objects.get(entity)?.object;
  }
  query(tag) {
    const ids = this.#tags.get(key(tag, 'tag'));
    return ids ? Array.from(ids, (id) => this.#objects.get(id).object) : [];
  }
  objectIndex() {
    const index = new Map();
    for (const { object, names, tags } of this.#objects.values()) {
      index.set(object, { gameIds: [...names], tags: [...tags.keys()] });
    }
    return index;
  }
  // A level-local proximity trigger. Unlike a body it can track a script-owned
  // Object3D. A wider release radius prevents cycling on a region boundary.
  zone(id, object, { center, radius, exitRadius = radius, enabled = () => true, onEnter, onExit }) {
    this.#live();
    key(id, 'zone ID');
    if (
      !object?.isObject3D ||
      !Array.isArray(center) ||
      center.length !== 2 ||
      !center.every(Number.isFinite) ||
      !Number.isFinite(radius) ||
      radius <= 0 ||
      !Number.isFinite(exitRadius) ||
      exitRadius < radius ||
      typeof enabled !== 'function' ||
      [onEnter, onExit].some((cb) => cb !== undefined && typeof cb !== 'function')
    )
      throw TypeError('Expected an Object3D, finite XZ center, positive radii and zone callbacks');
    const [x, z] = center;
    let inside = false;
    const zone = {
      get inside() {
        return inside;
      },
    };
    return this.use('zone:' + id, (scope) => {
      scope[inspectGroup]('zones', id, () => zone.inside);
      scope.onTick(() => {
        if (!enabled()) return;
        const p = object.position;
        const next = (p.x - x) ** 2 + (p.z - z) ** 2 <= (inside ? exitRadius : radius) ** 2;
        if (next === inside) return;
        inside = next;
        if (inside) onEnter?.();
        else onExit?.();
      });
      scope.onLeave(() => {
        inside = false;
      });
      return zone;
    });
  }

  world(id, options) {
    return this.use(id, (scope) => mountWorld(scope, options));
  }

  // A factory gets its own teardown stack. Its return value stays a plain
  // object, never a proxy. Only explicitly owned resources get disposed.
  use(id, setup) {
    this.#live();
    // Unnamed, non-persistent adapters use a private symbol.
    if (typeof id !== 'symbol') key(id, 'component ID');
    if (this.#components.has(id)) throw Error('Duplicate component ID ' + id);
    if (typeof setup !== 'function') throw TypeError('Expected a component factory');
    const scope = this[sceneScope](id);
    this.#components.set(id, scope);
    let mounted = false;
    scope.onLeave(() => this.#components.delete(id));
    const listen = (start) => {
      scope.live();
      const stop = start();
      scope.onLeave(stop);
      return () => {
        scope.forget(stop);
        stop();
      };
    };
    const step = (phase, callback) => {
      if (typeof callback !== 'function') throw TypeError('Expected a step callback');
      return listen(() => this.#game[phase]((time) => callback(time)));
    };
    const observe = (group, name, read) => listen(() => this[inspectGroup](group, name, read));
    const context = {
      id,
      root: this.root,
      dispose: scope.dispose,
      onLeave: scope.onLeave,
      own: (value) => {
        scope.live();
        return own(scope, value);
      },
      add: scope.add,
      register: scope.register,
      body: scope.body,
      actor: (node, options) => {
        scope.live();
        return this.#actor(node, options, scope);
      },
      onTick: (callback) => step('onTick', callback),
      afterPhysics: (callback) => step('afterPhysics', callback),
      afterStep: (callback) => step('afterStep', callback),
      onReady: (callback) => listen(() => this.onReady(callback)),
      onInput: (action, callback) => listen(() => this.#input('on', action, callback)),
      onRelease: (action, callback) => listen(() => this.#input('onRelease', action, callback)),
      [inspectGroup]: observe,
      inspect: (read) => observe('components', id, read),
      persist: (hooks) => {
        scope.live();
        this.persist(id, hooks);
        try {
          scope.onLeave(() => {
            this.#writers.delete(id);
            this.#writerVersion++;
            // Explicit removal retires the row even if another mount is
            // pending. Failed setup can be retried with the original save.
            if (mounted && this.#saved) delete this.#saved[id];
          });
        } catch (error) {
          // restore() may itself remove the component or change levels.
          if (this.#writers.get(id) === hooks) this.#writers.delete(id);
          throw error;
        }
      },
    };
    try {
      const result = synchronous(setup(context), 'component setup', id);
      scope.live();
      mounted = true;
      return result;
    } catch (error) {
      try {
        scope.dispose();
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Component setup and cleanup failed: ' + id);
      }
      throw error;
    }
  }

  remove(id) {
    this.#live();
    const scope = this.#components.get(key(id, 'component ID'));
    if (!scope) return false;
    scope.dispose();
    return true;
  }
  // Never hand a component a reference into the last committed checkpoint.
  persist(id, hooks) {
    this.#live();
    key(id, 'persistent ID');
    if (this.#writers.has(id))
      throw Error('Duplicate persistent ID "' + id + '" in level "' + this.name + '"');
    if (typeof hooks?.save !== 'function' || typeof hooks.restore !== 'function')
      throw TypeError('Expected save and restore callbacks for "' + id + '"');
    this.#writers.set(id, hooks);
    this.#writerVersion++;
    try {
      if (Object.hasOwn(this.#saved, id)) {
        synchronous(hooks.restore(copyState(this.#saved[id])), 'restoration', id);
      }
    } catch (error) {
      this.#writers.delete(id);
      throw error;
    }
  }
  capture() {
    // Once all mounts have succeeded only registered components own state.
    // Keep the original checkpoint intact if this staged transition fails.
    const snapshot = new Map(
      this.#pending.size || this.#ready.size ? Object.entries(this.#saved) : [],
    );
    // A hook may unload itself and mount a new writer with the same key.
    // A live Map iterator could otherwise visit that key indefinitely.
    const version = this.#writerVersion;
    for (const [id, hooks] of this.#writers) {
      snapshot.set(id, synchronous(hooks.save(), 'save', id));
      if (version !== this.#writerVersion) throw Error('Checkpoint bindings changed during save');
    }
    if (snapshot.size) return copyState(Object.fromEntries(snapshot));
  }
  whenReady(resource, mount) {
    this.#live();
    if (typeof mount !== 'function') throw TypeError('Expected a level mount callback');
    const token = {};
    this.#pending.set(token, mount);
    return awaitMount(resource, this.#pending, token);
  }
  loadScene(layout, files) {
    this.#live();
    const resource = this.#game.loadScene(layout, files);
    const token = {};
    this.#pending.set(token, (asset) => asset.spawn(this));
    return awaitMount(resource, this.#pending, token, true);
  }
  actor(object, options) {
    return this.#actor(object, options, this);
  }
  #actor(object, options, owner) {
    this.#live();
    if (!object?.isObject3D || object === this.root || object.isScene)
      throw TypeError('Expected an actor Object3D');
    if (object.parent) {
      let current = object.parent;
      while (current && current !== this.root) current = current.parent;
      if (!current) throw Error('Actor already belongs to a different scene or level');
    }
    const actor = this.#game.actors.add(object, options);
    owner.onLeave(() => actor.remove());
    if (!object.parent) owner.add(object);
    return actor;
  }
  mount(panel, bounds) {
    this.#live();
    const detach = this.#game.ui.mount(panel, bounds);
    let mounted = true;
    const release = () => {
      if (!mounted) return;
      mounted = false;
      detach();
      panel.dispose();
    };
    this.onLeave(release);
    return release;
  }
  sound(name, wav, options) {
    this.#live();
    const release = this.#game.audio.mountSample(name, wav, options);
    this.onLeave(release);
    return release;
  }
  onInput(action, callback) {
    return this.#listen('on', action, callback);
  }
  onRelease(action, callback) {
    return this.#listen('onRelease', action, callback);
  }
  #listen(method, action, callback) {
    const stop = this.#input(method, action, callback);
    this.onLeave(stop);
    return stop;
  }
  #input(method, action, callback) {
    this.#live();
    if (typeof callback !== 'function') throw TypeError('Expected an input callback');
    // Keep subscriptions distinct even when two levels use the same function.
    return this.#game.input[method](action, (event) => callback(event));
  }
  onLeave(cleanup) {
    this.#live();
    if (typeof cleanup !== 'function') throw TypeError('Expected a cleanup function');
    this.#cleanups.push(cleanup);
  }
  // Explicit ownership prevents disposal of shared materials used by another level.
  own(resource) {
    this.#live();
    return own(this, resource);
  }
  #step(phase, callback) {
    this.#live();
    if (typeof callback !== 'function') throw TypeError('Expected a tick callback');
    const stop = this.#game[phase]((step) => callback(step));
    this.onLeave(stop);
    return () => {
      forget(this.#cleanups, stop);
      stop();
    };
  }
  onTick(callback) {
    return this.#step('onTick', callback);
  }
  afterPhysics(callback) {
    return this.#step('afterPhysics', callback);
  }
  afterStep(callback) {
    return this.#step('afterStep', callback);
  }
  character(object, options) {
    return this.body(object, { ...options, type: 'character' });
  }
  kinematic(object, options) {
    return this.body(object, { ...options, type: 'kinematic' });
  }
  body(object, options) {
    this.#live();
    return this.#attach(object, options, this);
  }
  // A gate can be an asset node, a child of one, or a separate collision proxy.
  // Bind cleanup to its owner at registration time, even if it is reparented later.
  barrier(object, { grid, cells, enabled = true, size, ...surface }) {
    this.#live();
    if (
      !object?.isObject3D ||
      !Array.isArray(size) ||
      size.length !== 3 ||
      !Array.from(size).every((v) => Number.isFinite(v) && v > 0)
    )
      throw TypeError('Expected an Object3D and positive barrier dimensions');
    if (grid === undefined ? cells !== undefined : !grid?.obstacle || !cells?.length)
      throw TypeError('Provide a grid and its occupied cells together');
    let owner;
    for (let node = object; node && !owner; node = node.parent) owner = this.#scopes.get(node);
    const physics = this.#game.physics;
    const options = { ...surface, type: 'static', collider: 'box', size: [...size] };
    const obstacle = grid?.obstacle(cells, false);
    let body,
      disposed = false;
    function detach() {
      if (body && physics.get(object) === body) body.destroy();
      body = undefined;
    }
    function setEnabled(value) {
      if (disposed) throw Error('Barrier disposed');
      if (typeof value !== 'boolean') throw TypeError('Expected a boolean barrier state');
      if (value === !!body) return;
      if (value) {
        body = physics.attach(object, options);
        try {
          obstacle?.setEnabled(true);
        } catch (error) {
          detach();
          throw error;
        }
      } else {
        obstacle?.setEnabled(false);
        detach();
      }
    }
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (owner) owner.forget(dispose);
      else forget(this.#cleanups, dispose);
      try {
        detach();
      } finally {
        obstacle?.dispose();
      }
    };
    try {
      setEnabled(enabled);
      (owner ?? this).onLeave(dispose);
    } catch (error) {
      dispose();
      throw error;
    }
    return {
      get enabled() {
        return !!body;
      },
      setEnabled,
      dispose,
    };
  }
  #attach(object, options, owner) {
    const physics = this.#game.physics;
    const body = physics.attach(object, options);
    owner.onLeave(() => {
      if (physics.get(object) === body) body.destroy();
    });
    return body;
  }
  [sceneScope](name = this.name) {
    this.#live();
    let cleanups = [];
    const live = () => {
      if (!cleanups) throw Error('Inactive scope');
      this.#live();
    };
    const scope = {
      live,
      onLeave(callback) {
        live();
        if (typeof callback !== 'function') throw TypeError('Expected a cleanup function');
        cleanups.push(callback);
      },
      forget(callback) {
        forget(cleanups, callback);
      },
      add: (node) => {
        live();
        if (!node?.isObject3D || node === this.root || node.parent || this.#scopes.has(node))
          throw TypeError('Expected a detached, unowned Object3D');
        scope.onLeave(() => {
          this.#scopes.delete(node);
          node.removeFromParent();
        });
        this.#scopes.set(node, scope);
        this.add(node);
      },
      register: (id, node, tags = []) => {
        live();
        this.register(id, node, tags);
        scope.onLeave(() => this.#unregister(id));
        return node;
      },
      body: (object, options) => {
        live();
        return this.#attach(object, options, scope);
      },
      dispose: () => {
        if (!cleanups) return;
        const list = cleanups;
        cleanups = null;
        // Repeated load/unload must not accumulate stale closures.
        forget(this.#cleanups, scope.dispose);
        const errors = unwind(list, String(name));
        if (errors.length) throw new AggregateError(errors, 'Scene cleanup failed');
      },
    };
    this.onLeave(scope.dispose);
    return scope;
  }
  dispose() {
    const list = this.#cleanups;
    if (!list) return;
    this.#cleanups = null;
    this.#pending.clear();
    this.#ready.clear();
    const errors = unwind(list, this.name);
    this.#aliases.clear();
    this.#objects.clear();
    this.#tags.clear();
    this.#writers.clear();
    this.#observations.clear();
    this.#components.clear();
    this.#saved = undefined;
    if (errors.length) throw new AggregateError(errors, 'Level cleanup failed');
  }
}

export class Levels {
  #game;
  #builders = new Map();
  [physicsReady]() {
    this.#active?.[physicsReady]();
  }
  #active;
  #switching = false;
  #progress;
  #identity;
  constructor(game, progress = new Progress(), identity = new ObjectIds()) {
    this.#identity = identity;
    this.#game = game;
    this.#progress = progress;
  }
  gameplay() {
    return this.#active?.gameplay();
  }
  get detail() {
    return this.#active?.detail;
  }
  get [levelTransition]() {
    return this.#switching;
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
  // Terminal shutdown cannot depend on a successful save. Drop the source
  // before unwinding so callbacks cannot resurrect a half-disposed level.
  dispose() {
    if (!this.#game) return;
    if (this.#switching) throw Error('Cannot dispose during a level transition');
    const old = this.#active;
    this.#active = this.#game = undefined;
    this.#builders.clear();
    this.#progress.commitLevels(new Map());
    old?.dispose();
  }
  add(name, build) {
    if (!this.#game) throw Error('Levels disposed');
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
    if (!this.#game) throw Error('Levels disposed');
    const build = this.#builders.get(name);
    if (!build) throw RangeError('Unknown level ' + name);
    if (this.#switching) throw Error('Nested level transition');
    this.#switching = true;
    let level;
    try {
      const rows = this.#progress.captureLevels();
      level = new Level(this.#game, name, rows.get(name), this.#identity);
      const result = build(level);
      if (typeof result?.then === 'function') {
        result.catch?.(() => {});
        throw TypeError('Preload asynchronous resources before entering a level');
      }
      if (typeof result === 'function') level.onLeave(result);
      const previous = this.#active;
      // Object3D.add synchronously dispatches user listeners and can throw
      // after parenting the root. Keep the prior level live until it returns.
      this.#game.scene.add(level.root);
      if (level.root.parent !== this.#game.scene) throw Error('Level detached during mount');
      this.#active = level;
      this.#progress.commitLevels(rows, level);
      previous?.dispose();
    } catch (error) {
      if (level && this.#active !== level)
        disposeAll([level], 'Level setup and cleanup failed', error);
      throw error;
    } finally {
      this.#switching = false;
    }
  }
  clear() {
    if (!this.#game) return;
    if (this.#switching) throw Error('Nested level transition');
    const old = this.#active;
    this.#switching = true;
    try {
      this.#progress.commitLevels(this.#progress.captureLevels());
      this.#active = undefined;
      old?.dispose();
    } finally {
      this.#switching = false;
    }
  }
}
