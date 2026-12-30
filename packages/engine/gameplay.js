import { Vector3 } from '@tide3d/three';
import { Resource, disposeAll, syncAsset } from './resource.js';

// Paths use parent-local coordinates. A patrol drives a visual actor, never
// a physics body. Interaction distance is measured in world coordinates.
export class Actors {
  #game;
  // A bare attachment only reserves its object. Only actors with an
  // interaction handler participate in nearest-neighbour lookups.
  #actors = new WeakMap();
  #interactions = new Map();
  constructor(game) {
    this.#game = game;
  }

  dispose() {
    this.#interactions.clear();
    this.#actors = new WeakMap();
    this.#game = undefined;
  }

  add(object, { path = [], speed = 1, radius = 1.5, onInteract } = {}) {
    if (!this.#game) throw Error('Actors disposed');
    if (
      !object?.isObject3D ||
      this.#actors.has(object) ||
      !Number.isFinite(speed) ||
      speed < 0 ||
      !Number.isFinite(radius) ||
      radius < 0 ||
      (onInteract !== undefined && typeof onInteract !== 'function')
    )
      throw new TypeError('Expected a unique actor, speed and interaction radius');
    const points = path.map((p) => {
      if (p.length !== 3 || !p.every(Number.isFinite))
        throw new TypeError('Expected an XYZ waypoint');
      return new Vector3().fromArray(p);
    });
    let stop;
    const actor = {
      object,
      paused: false,
      remove: () => {
        if (this.#actors.get(object) !== actor) return;
        this.#actors.delete(object);
        this.#interactions.delete(object);
        stop?.();
        stop = undefined;
      },
    };
    if (points.length && speed > 0) {
      const route = new Vector3();
      let index = 0;
      stop = this.#game.onTick(({ delta }) => {
        if (actor.paused) return;
        let travel = speed * delta;
        // Bound work even for zero-length loops.
        for (let i = 0; i <= points.length && travel > 0; i++) {
          route.subVectors(points[index], object.position);
          const distance = route.length();
          if (distance > travel) {
            object.position.addScaledVector(route, travel / distance);
            break;
          }
          object.position.copy(points[index]);
          travel -= distance;
          index = (index + 1) % points.length;
        }
      });
    }
    this.#actors.set(object, actor);
    if (onInteract) this.#interactions.set(object, { actor, radius, onInteract });
    return actor;
  }

  interact(player) {
    const available = [];
    for (const entry of this.#interactions.values()) {
      let node = entry.actor.object;
      while (node && node.visible && node !== this.#game.scene) node = node.parent;
      if (node === this.#game.scene && node.visible) available.push(entry);
    }
    if (!available.length) return false;
    const [from, ...positions] = this.#game.worldPositions([
      player,
      ...available.map((e) => e.actor.object),
    ]);
    let chosen,
      best = Infinity;
    for (const [i, entry] of available.entries()) {
      const d = from.distanceToSquared(positions[i]);
      if (d <= entry.radius ** 2 && d < best) {
        chosen = entry;
        best = d;
      }
    }
    if (!chosen) return false;
    chosen.onInteract(player, chosen.actor);
    return true;
  }
}

// Three clones the node hierarchy but shares mesh geometry and materials.
// Only the factory knows which of those resources this template owns.
function staticPrefab(key, template, dispose) {
  if (!template?.isObject3D) throw TypeError('Expected a synchronous Object3D prefab ' + key);
  const resource = new Resource(template, dispose);
  try {
    template.traverse((node) => {
      if (node.isSkinnedMesh || node.isBone)
        throw TypeError('Expected a static prefab without a skeleton ' + key);
    });
  } catch (error) {
    disposeAll([resource], 'Invalid prefab cleanup failed', error);
  }
  const handle = Object.freeze({
    get active() {
      return resource.active;
    },
    get retired() {
      return resource.retired;
    },
    get released() {
      return resource.released;
    },
    spawn(level) {
      if (resource.retired) throw Error('Cannot spawn retired prefab ' + key);
      const pin = resource.acquire();
      let object;
      let live = true;
      const leave = () => {
        if (!live) return;
        live = false;
        try {
          object?.removeFromParent();
        } finally {
          pin.dispose();
        }
      };
      try {
        object = pin.value.clone();
        level.onLeave(leave);
        level.add(object);
      } catch (error) {
        disposeAll([{ dispose: leave }], 'Prefab rollback failed', error);
      }
      return object;
    },
  });
  return { handle, dispose: () => resource.dispose() };
}

// GameAssets.load memoizes borrowed values. Managed resources use prefab or
// AssetStream. Clearing the cache invalidates pending factories and promises.
export class GameAssets {
  #entries = new Map();
  #prefabs = new Map();
  #building = new Set();
  #closed = false;
  #open(key) {
    if (this.#closed) throw Error('Asset cache closed');
    if (typeof key !== 'string' || !key.trim()) throw TypeError('Expected an asset key');
    if (this.#building.has(key)) throw Error('Circular asset dependency ' + key);
  }
  #create(key, factory) {
    this.#building.add(key);
    try {
      return factory();
    } finally {
      this.#building.delete(key);
    }
  }
  load(key, loader) {
    this.#open(key);
    if (this.#prefabs.has(key)) throw Error('Asset key already used by a prefab ' + key);
    const current = this.#entries.get(key);
    if (current) return current.value;
    if (typeof loader !== 'function') throw TypeError('Expected an asset loader');
    const entry = {};
    this.#entries.set(key, entry);
    const valid = () => {
      if (this.#entries.get(key) !== entry) throw Error('Asset request retired: ' + key);
    };
    try {
      const result = this.#create(key, loader);
      if (typeof result?.then === 'function') {
        entry.value = Promise.resolve(result).then((value) => {
          valid();
          return value;
        });
        entry.value.catch(() => {
          if (this.#entries.get(key) === entry) this.#entries.delete(key);
        });
      } else {
        valid();
        entry.value = result;
      }
      return entry.value;
    } catch (error) {
      this.#entries.delete(key);
      throw error;
    }
  }
  // Unmanaged Three clones borrow geometry, materials and textures.
  spawn(key, create) {
    const template = this.load(key, () => {
      const value = syncAsset(create());
      if (!value?.isObject3D) throw TypeError('Expected an Object3D prefab');
      return value;
    });
    if (!template?.isObject3D) throw new TypeError('Expected an Object3D prefab');
    return template.clone();
  }
  prefab(key, create, { dispose } = {}) {
    this.#open(key);
    if (this.#entries.has(key)) throw Error('Prefab key already used by an asset ' + key);
    const current = this.#prefabs.get(key);
    if (current) return current.handle;
    if (typeof create !== 'function') throw TypeError('Expected a prefab factory');
    if (dispose !== undefined && typeof dispose !== 'function')
      throw TypeError('Expected a prefab cleanup function');
    const index = this.#prefabs;
    const prefab = this.#create(key, () => staticPrefab(key, syncAsset(create()), dispose));
    if (index !== this.#prefabs) {
      prefab.dispose();
      throw Error('Prefab request retired: ' + key);
    }
    index.set(key, prefab);
    return prefab.handle;
  }
  release(key) {
    const prefab = this.#prefabs.get(key);
    if (!prefab) return this.#entries.delete(key);
    this.#prefabs.delete(key);
    prefab.dispose();
    return true;
  }
  clear() {
    this.#entries.clear();
    const prefabs = this.#prefabs;
    this.#prefabs = new Map();
    disposeAll(prefabs.values(), 'Prefab cleanup failed');
  }
  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.clear();
  }
}
