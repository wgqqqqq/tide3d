import type { Inventory, InventorySnapshot, ResourceAmounts } from './inventory.js';
import type { Object3D, Vector3 } from '@tide3d/three';
import type { NavGrid } from './navigation.js';
export type BuildingState = Readonly<Record<string, number | boolean | string>>;
export type GroundPoint = Vector3 | readonly [number, number];
export interface BuildingPiece {
  /** Borrowed static model, with its origin at ground center. */
  model: Object3D;
  /** Width, height and depth in world units. */
  size: readonly [number, number, number];
  cost?: ResourceAmounts;
  solid?: boolean;
  /** Defaults for JSON scalar fields owned by this instance. */
  state?: BuildingState;
  /** Apply appearance to the model clone on mount and after state changes. */
  onSync?: (model: Object3D, state: BuildingState, building: Building) => void;
  /** Solid objects reserve their footprint if the site has navigation. */
  navBlock?: boolean;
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
  /** Read-only current values, updated by site.setState. */
  readonly state: BuildingState;
}
export interface BuildSiteOptions {
  pieces: Readonly<Record<string, BuildingPiece>>;
  grid?: number;
  /** World XZ of grid cell (0, 0) and distance between cell centres. */
  navigation?: { grid: NavGrid; origin?: readonly [number, number]; cellSize?: number };
  y?: number;
  /** A record seeds private stock. An Inventory is shared and persisted by its owner. */
  inventory?: Inventory | ResourceAmounts;
  blocked?: (piece: Footprint) => boolean;
  /** Include private stock and placements when saving and rebuilding this level. */
  persist?: boolean;
  active?: boolean;
}
export interface BuildSite {
  readonly buildings: readonly Building[];
  /** Only currently mounted records. buildings also includes dormant ones. */
  readonly mounted: readonly Building[];
  readonly active: boolean;
  /** Patch declared fields. Returns false for an unknown or removed ID. */
  setState(id: string, patch: BuildingState): boolean;
  setActive(active: boolean): void;
  readonly inventory: Inventory;
  check(key: string, position: GroundPoint, turn?: number): Placement;
  preview(key: string, position: GroundPoint, turn?: number): Placement;
  hide(): void;
  place(key: string, position: GroundPoint, turn?: number): Building | undefined;
  remove(id: string, options?: { refund?: boolean }): boolean;
  snapshot(): {
    version: 2;
    next: number;
    inventory: InventorySnapshot | null;
    buildings: (Pick<Building, 'key' | 'x' | 'z' | 'id' | 'turn'> & { state?: BuildingState })[];
  };
  dispose(): void;
}
