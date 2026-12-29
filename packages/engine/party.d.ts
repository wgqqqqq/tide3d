import type { Object3D } from '@tide3d/three';
import type { Level } from './levels.js';
import type { NavGrid } from './navigation.js';
import type { SquadMember, SquadSnapshot, SquadHit, SquadStatus } from './squad.js';

export interface PartyMember extends SquadMember {
  object: Object3D;
  /** A local XZ staging point. Allies move here before the encounter. */
  rally?: readonly [number, number];
  speed?: number;
}
export interface PartyOptions {
  grid: NavGrid;
  origin?: readonly [number, number];
  cellSize?: number;
  allies: readonly PartyMember[];
  /** Enemies defend their initial positions. */
  enemies: readonly PartyMember[];
  /** Freeze movement, damage and cooldowns while false. */
  enabled?: () => boolean;
  /** Show the party and send allies to their rally points. */
  deploy?: () => boolean;
  /** Advance combat and chase defenders only while true. */
  engage?: () => boolean;
  onHits?: (hits: SquadHit[], state: SquadSnapshot) => void;
}
export interface PartySnapshot extends SquadSnapshot {
  bonus: number;
  positions: Record<string, [number, number]>;
}
export class Party {
  /** Construct through addParty(level, id, options). */
  private constructor();
  readonly status: SquadStatus;
  readonly canAssist: boolean;
  /** Queue one extra hit for the next battle step if the party has a target in range. */
  assist(power: number): boolean;
  /** Reset a lost encounter to starting positions and full health. */
  retry(): boolean;
  snapshot(): PartySnapshot;
}
