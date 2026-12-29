import type { Level } from './levels.js';
import type { SceneAsset, SceneInstance } from './scene-asset.js';

export interface AssetLease<T> {
  readonly value: T;
  dispose(): void;
}
export interface AssetRef<T> {
  readonly key: string;
  acquire(): Promise<AssetLease<T>>;
  /** Warm the cache without reserving memory after loading. */
  preload(): Promise<void>;
}
export interface SceneSlot {
  readonly key: string | undefined;
  readonly current: SceneInstance | undefined;
  /** A superseded or cancelled request resolves to undefined. */
  show(ref: AssetRef<SceneAsset>): Promise<SceneInstance | undefined>;
  clear(): void;
  dispose(): void;
}
type Values<D> = { -readonly [K in keyof D]: D[K] extends AssetRef<infer V> ? V : never };

export class AssetStream {
  constructor(options?: { budgetBytes?: number });
  /** Soft limit on declared resident bytes. Active assets are never evicted. */
  budgetBytes: number;
  readonly stats: {
    ready: number;
    loading: number;
    pinned: number;
    bytes: number;
    budgetBytes: number;
    evictions: number;
  };
  define<T, const D extends readonly AssetRef<unknown>[] = []>(
    key: string,
    loader: (...dependencies: Values<D>) => T | Promise<T>,
    options?: { bytes?: number; needs?: D; dispose?: (value: T) => void },
  ): AssetRef<T>;
  regions(
    level: Level,
    options: import('./regions.js').RegionOptions,
  ): import('./regions.js').Regions;
  slot(level: Level): SceneSlot;
  dispose(): void;
}
