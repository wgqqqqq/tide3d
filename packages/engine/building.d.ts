import type { Object3D, Vector3 } from '@tide3d/three';
export type GroundPoint = Vector3 | readonly [number, number];
export interface BuildingPiece {
  /** Borrowed static model, with its origin at ground center. */
  model: Object3D;
  /** Width, height and depth in world units. */
  size: readonly [number, number, number];
  cost?: Readonly<Record<string, number>>;
  solid?: boolean;
  tags?: readonly string[];
}
export interface Footprint {
  readonly key: string;
  readonly x: number;
  readonly z: number;
  readonly turn: number;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}
export interface Placement extends Footprint {
  readonly ok: boolean;
  readonly reason?: 'occupied' | 'blocked' | 'resources' | 'inactive';
}
export interface Building extends Footprint {
  readonly id: string;
}
export interface BuildSiteOptions {
  pieces: Readonly<Record<string, BuildingPiece>>;
  grid?: number;
  y?: number;
  resources?: Readonly<Record<string, number>>;
  blocked?: (piece: Footprint) => boolean;
  /** Include stock and placements when saving and rebuilding this level. */
  persist?: boolean;
  active?: boolean;
}
export interface BuildSite {
  readonly buildings: readonly Building[];
  readonly active: boolean;
  setActive(active: boolean): void;
  amount(name: string): number;
  grant(name: string, amount?: number): number;
  check(key: string, position: GroundPoint, turn?: number): Placement;
  preview(key: string, position: GroundPoint, turn?: number): Placement;
  hide(): void;
  place(key: string, position: GroundPoint, turn?: number): Building | undefined;
  remove(id: string, options?: { refund?: boolean }): boolean;
  snapshot(): {
    version: 1;
    next: number;
    resources: Record<string, number>;
    buildings: Pick<Building, 'key' | 'x' | 'z' | 'id' | 'turn'>[];
  };
  dispose(): void;
}
