import type { Vector3 } from '@tide3d/three';
import type { AssetRef } from './stream.js';
import type { SceneAsset, SceneInstance } from './scene-asset.js';
export type GroundPoint = Vector3 | readonly [number, number];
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

/** A synchronous square of generated XZ cells. Own with level.own().
 * Cells use floor(position/size). Keep persistent changes keyed by (x,z)
 * outside the callbacks. Each live cell owns a distinct object returned by create. */
export function streamCells<T>(
  size: number,
  radius: number,
  create: (ix: number, iz: number, seed: number) => T,
  release: (cell: T) => void,
  seed?: number,
): CellStream;
export interface CellStream {
  update(x: number, z: number): void;
  readonly stats: { readonly live: number; readonly loaded: number; readonly retired: number };
  dispose(): void;
}
