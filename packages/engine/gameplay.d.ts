import type { Object3D } from '@tide3d/three';
import type { Game } from './index.js';
import type { Level } from './levels.js';
export interface Actor<T extends Object3D = Object3D> {
  readonly object: T;
  paused: boolean;
  remove(): void;
}
export interface ActorOptions<T extends Object3D = Object3D> {
  path?: ReadonlyArray<readonly [number, number, number]>;
  speed?: number;
  radius?: number;
  onInteract?: (player: Object3D, actor: Actor<T>) => void;
}
export class Actors {
  dispose(): void;
  constructor(game: Game);
  add<T extends Object3D>(object: T, options?: ActorOptions<T>): Actor<T>;
  interact(player: Object3D): boolean;
}

/** One cached static Object3D template and its level-owned instances. */
export interface Prefab<T extends Object3D = Object3D> {
  /** Instances owned by levels, including invisible or temporarily detached nodes. */
  readonly active: number;
  /** Removed from the cache. New spawns are rejected immediately. */
  readonly retired: boolean;
  /** Retired and no level owns an instance. GPU reclamation may occur later. */
  readonly released: boolean;
  /** Attach a clone to the level. Nodes are independent, mesh resources are shared. */
  spawn(level: Level): T;
}

export class GameAssets {
  /** Borrowed value. Removing its key cancels any outstanding lookup. */
  load<T>(key: string, loader: () => T): T;
  spawn<T extends Object3D>(key: string, create: () => T): T;
  /**
   * Cache a synchronous, static template. First registration chooses the factory and
   * optional cleanup. Only dispose resources owned exclusively by this template.
   */
  prefab<T extends Object3D>(
    key: string,
    create: () => T,
    options?: { dispose?: (template: T) => void },
  ): Prefab<T>;
  /** Evict immediately. Prefab cleanup waits for the last owning level to exit. */
  release(key: string): boolean;
  clear(): void;
  /** Permanently close this cache, including outstanding lookups. */
  dispose(): void;
}
