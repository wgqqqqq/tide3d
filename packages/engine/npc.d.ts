import type { Object3D } from '@tide3d/three';
import type { NavGrid } from './navigation.js';
import type { Level } from './levels.js';

type NPCPoint = readonly [number, number];
export type NPCEvent = { type: 'talk' };
export interface NPCSnapshot {
  id: string;
  name: string;
  state: string;
  line: string | null;
  waypoint: number;
  behavior: (Record<string, unknown> & { kind: string }) | null;
}

/** A behavior can use the same navigator without owning a second motion clock. */
export interface NPCContext {
  readonly object: Object3D;
  readonly root: Object3D;
  readonly cellSize: number;
  readonly home: NPCPoint;
  active(): boolean;
  inBounds(point: NPCPoint): boolean;
  near(a: Object3D, b: Object3D, radius: number): boolean;
  move(point: NPCPoint, delta: number): boolean;
  stop(): void;
}
export interface NPCBehavior {
  readonly kind: string;
  readonly state?: string;
  readonly interaction?: 'dialogue' | 'immediate' | 'disabled';
  /** Return true to consume this tick instead of patrolling. */
  step?(delta: number): boolean;
  interact?(player: Object3D): void;
  pause?(): void;
  inspect?(): Record<string, unknown>;
  save?(): unknown;
  restore?(state: unknown): void;
  dispose?(): void;
}
export interface NPCOptions<B extends NPCBehavior | undefined = NPCBehavior | undefined> {
  grid: NavGrid;
  name?: string;
  origin?: NPCPoint;
  cellSize?: number;
  speed?: number;
  patrol?: readonly NPCPoint[];
  tags?: readonly string[];
  dialogue?: readonly string[];
  radius?: number;
  behavior?: (actor: NPCContext) => B;
  persist?: boolean;
  enabled?: () => boolean;
  onEvent?: (event: NPCEvent) => void;
}

export class NPC<
  T extends Object3D = Object3D,
  B extends NPCBehavior | undefined = NPCBehavior | undefined,
> {
  private constructor();
  readonly id: string;
  readonly object: T;
  readonly name: string;
  readonly state: string;
  readonly line: string | null;
  readonly lastLine: boolean;
  readonly behavior: B;
  canTalk(player: Object3D): boolean;
  talk(player: Object3D): boolean;
  cancel(): void;
  snapshot(): NPCSnapshot;
}
export function addNPC<T extends Object3D, B extends NPCBehavior | undefined = undefined>(
  level: Level,
  id: string,
  object: T,
  options: NPCOptions<B>,
): NPC<T, B>;
export function getNPC<T extends Object3D>(object: T | null | undefined): NPC<T> | undefined;
