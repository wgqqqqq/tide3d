import type { GroundPoint } from './building.js';
import type { AssetRef } from './stream.js';
import type { SceneAsset, SceneInstance } from './scene-asset.js';
export interface RegionOptions {
  /** Mount within this XZ distance. */
  radius: number;
  /** Keep an already active region until it passes this distance. */
  retain?: number;
  /** Start warming before entry. Must be at least retain. */
  preload?: number;
  concurrency?: number;
}
export interface Regions {
  add(ref: AssetRef<SceneAsset>, center: readonly [number, number]): this;
  update(source: GroundPoint): void;
  get(key: string): SceneInstance | undefined;
  retry(key: string): boolean;
  readonly stats: {
    active: string[];
    running: number;
    queued: number;
    failures: { key: string; error: string }[];
  };
  dispose(): void;
}
