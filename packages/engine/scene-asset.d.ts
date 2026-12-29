import type { Group } from '@tide3d/three';
import type { Body, KinematicBody, Level, RampBodyOptions } from './index.js';

type XYZ = readonly [number, number, number];
export interface SceneNode {
  id: string;
  /** An optional static GLB. Omit for a spawn point or invisible collision volume. */
  asset?: string;
  /** Unique name within the file. Defaults to the imported scene root. */
  node?: string;
  at?: XYZ;
  /** Euler angles in radians. Visual transforms don't rotate or resize physical boxes. */
  rotation?: XYZ;
  scale?: XYZ;
  tags?: readonly string[];
  body?: { type: 'static' | 'kinematic'; size: XYZ; collider?: 'box' } | RampBodyOptions;
}
export interface SceneLayout {
  version: 1;
  nodes: readonly SceneNode[];
}
export interface SceneInstance {
  /** True after manual disposal or level exit. */
  readonly disposed: boolean;
  /** Remove the scene's nodes, IDs, tags and colliders. Safe to repeat. */
  dispose(): void;
  get(id: string): Group;
  body(id: string): Body<Group>;
  size(id: string): XYZ;
  kinematic(id: string): KinematicBody<Group>;
}
export interface SceneAsset {
  readonly active: number;
  readonly retired: boolean;
  readonly assetCount: number;
  spawn(level: Level): SceneInstance;
  dispose(): void;
}
