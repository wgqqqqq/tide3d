import { Vector3 } from '@tide3d/three';

// Paths use parent-local coordinates. A patrol drives a visual actor, never
// a physics body. Interaction distance is measured in world coordinates.
export class Actors {
  #game;
  #actors = new Map();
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
    const route = new Vector3();
    let index = 0;
    const actor = {
      object,
      paused: false,
      remove: () => {
        if (this.#actors.get(object)?.actor !== actor) return;
        stop();
        this.#actors.delete(object);
      },
    };
    const stop = this.#game.onTick(({ delta }) => {
      if (actor.paused || !points.length || !speed) return;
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
    this.#actors.set(object, { actor, radius, onInteract });
    return actor;
  }

  interact(player) {
    const available = [];
    for (const entry of this.#actors.values()) {
      if (!entry.onInteract) continue;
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

// One cache per game. The loader may create a resource immediately or return
// a Promise. Share pending work and evict a failed load so it can be retried.
export class GameAssets {
  #entries = new Map();
  load(key, loader) {
    if (this.#entries.has(key)) return this.#entries.get(key);
    if (typeof key !== 'string' || !key || typeof loader !== 'function')
      throw new TypeError('Expected key and loader');
    const result = loader();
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
  release(key) {
    return this.#entries.delete(key);
  }
  clear() {
    this.#entries.clear();
  }
}
