import { Vector3 } from '@tide3d/three';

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

  add(object, { path = [], speed = 1, radius = 1.5, onInteract } = {}) {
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
  template.traverse((node) => {
    if (node.isSkinnedMesh || node.isBone)
      throw TypeError('Expected a static prefab without a skeleton ' + key);
  });
  let active = 0;
  let retired = false;
  function finish() {
    if (!retired || active || !template) return;
    const object = template;
    const cleanup = dispose;
    // A stale handle must not retain the graph, even if cleanup throws.
    template = dispose = null;
    cleanup?.(object);
  }
  const handle = {
    get active() {
      return active;
    },
    get retired() {
      return retired;
    },
    get released() {
      return template === null;
    },
    spawn(level) {
      if (retired) throw Error('Cannot spawn retired prefab ' + key);
      const object = template.clone();
      let live = true;
      const leave = () => {
        if (!live) return;
        live = false;
        try {
          object.removeFromParent();
        } finally {
          active--;
          finish();
        }
      };
      active++;
      try {
        level.onLeave(leave);
        level.add(object);
      } catch (error) {
        leave();
        throw error;
      }
      return object;
    },
  };
  return {
    handle,
    retire() {
      retired = true;
      finish();
    },
  };
}

// One cache per game. The loader may create a resource immediately or return
// a Promise. Share pending work and evict a failed load so it can be retried.
export class GameAssets {
  #entries = new Map();
  #prefabs = new Map();
  #building = new Set();
  // Factories can load dependencies, but cannot claim their own key twice.
  #create(key, factory) {
    if (this.#building.has(key)) throw Error('Circular asset dependency ' + key);
    this.#building.add(key);
    try {
      return factory();
    } finally {
      this.#building.delete(key);
    }
  }
  load(key, loader) {
    if (this.#prefabs.has(key)) throw Error('Asset key already used by a prefab ' + key);
    if (this.#entries.has(key)) return this.#entries.get(key);
    if (typeof key !== 'string' || !key || typeof loader !== 'function')
      throw new TypeError('Expected key and loader');
    const result = this.#create(key, loader);
    this.#entries.set(key, result);
    if (typeof result?.then === 'function') {
      Promise.resolve(result).catch(() => {
        if (this.#entries.get(key) === result) this.#entries.delete(key);
      });
    }
    return result;
  }
  // Clones share underlying Three geometry, materials and textures.
  spawn(key, create) {
    const template = this.load(key, create);
    if (!template?.isObject3D) throw new TypeError('Expected an Object3D prefab');
    return template.clone();
  }
  prefab(key, create, { dispose } = {}) {
    if (this.#entries.has(key)) throw Error('Prefab key already used by an asset ' + key);
    const current = this.#prefabs.get(key);
    if (current) return current.handle;
    if (typeof key !== 'string' || !key.trim() || typeof create !== 'function')
      throw TypeError('Expected a prefab key and factory');
    if (dispose !== undefined && typeof dispose !== 'function')
      throw TypeError('Expected a prefab cleanup function');
    const prefab = this.#create(key, () => staticPrefab(key, create(), dispose));
    this.#prefabs.set(key, prefab);
    return prefab.handle;
  }
  release(key) {
    const prefab = this.#prefabs.get(key);
    if (!prefab) return this.#entries.delete(key);
    this.#prefabs.delete(key);
    prefab.retire();
    return true;
  }
  clear() {
    this.#entries.clear();
    const prefabs = [...this.#prefabs.values()];
    this.#prefabs.clear();
    const errors = [];
    for (const prefab of prefabs) {
      try {
        prefab.retire();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Prefab cleanup failed');
  }
}
