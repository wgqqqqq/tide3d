import type { Object3D } from '@tide3d/three';
import type { NavGrid } from './navigation.js';

type Point = readonly [number, number];
export type NPCQuest = 'none' | 'available' | 'active' | 'failed' | 'ready' | 'completed';
export type NPCState =
  | 'idle'
  | 'patrol'
  | 'dialogue'
  | 'chasing'
  | 'fighting'
  | 'returning'
  | 'blocked'
  | 'defeated';
export interface NPCSnapshot {
  id: string;
  name: string;
  state: NPCState;
  quest: NPCQuest;
  title: string;
  line: string | null;
  reward: string | null;
  hp: number | null;
  maxHp: number | null;
  maxEnemyHp: number | null;
  enemyHp: number | null;
  waypoint: number;
}
export type NPCEvent =
  | { type: 'talk' | 'accept' | 'retry' | 'victory' | 'defeat' | 'reward' }
  | { type: 'attack'; hit: number; counter: number; assist: number };
export interface NPCOptions {
  /** Grid and local XZ coordinates in level.root. The NPC must be script-owned. */
  grid: NavGrid;
  name?: string;
  origin?: Point;
  cellSize?: number;
  speed?: number;
  patrol?: readonly Point[];
  tags?: readonly string[];
  dialogue?: readonly string[];
  /** Talk distance in local units. */
  radius?: number;
  /** A single defeat-and-report mission. Enemy and player are siblings of the NPC. */
  quest?: { title: string; enemy: Object3D; reward: string };
  combat?: {
    hp?: number;
    damage?: number;
    cooldown?: number;
    enemyHp?: number;
    enemyDamage?: number;
    enemyCooldown?: number;
    range?: number;
    assistDamage?: number;
    assistRange?: number;
  };
  /** Defaults to true. game.save() and the next level build handle persistence. */
  persist?: boolean;
  /** Optional fixed-tick guard, e.g. () => session.playing. */
  enabled?: () => boolean;
  onEvent?: (event: NPCEvent) => void;
}
/** Construct via level.npc(). Fixed-tick behaviour and resources are level-owned. */
export class NPC<T extends Object3D = Object3D> {
  private constructor();
  readonly id: string;
  readonly object: T;
  readonly name: string;
  readonly state: NPCState;
  readonly quest: NPCQuest;
  readonly line: string | null;
  readonly hp: number | null;
  readonly maxHp: number | null;
  readonly maxEnemyHp: number | null;
  readonly lastLine: boolean;
  readonly enemyHp: number | null;
  readonly reward: string | null;
  canTalk(player: Object3D): boolean;
  /** Start or advance dialogue, accept/retry a quest, or collect a reward once. */
  talk(player: Object3D): boolean;
  cancel(): void;
  /** Queue one attempt. Range, line of sight and cooldown apply at the next step. */
  assist(player: Object3D): boolean;
  snapshot(): NPCSnapshot;
}
