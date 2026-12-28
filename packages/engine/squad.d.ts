export interface SquadMember {
  id: string;
  hp: number;
  damage: number;
  /** Attack period in seconds, rounded up to whole simulation ticks. */
  cooldown: number;
  range: number;
}
export interface SquadOptions {
  allies: readonly SquadMember[];
  enemies: readonly SquadMember[];
}
export interface SquadMemberState {
  id: string;
  hp: number;
  target: string | null;
  cooldownTicks: number;
}
export type SquadStatus = 'active' | 'won' | 'lost';
export interface SquadSnapshot {
  version: 1;
  status: SquadStatus;
  allies: SquadMemberState[];
  enemies: SquadMemberState[];
}
export interface SquadHit {
  from: string;
  to: string;
  damage: number;
}
/** Small skirmish with 1–32 fighters per side. IDs must be unique and cannot be 'player'. */
export class Squad {
  constructor(options: SquadOptions);
  readonly status: SquadStatus;
  /** Advance one fixed tick. Distances use ally rows and enemy columns.
   * Optional player damage strikes the team's in-range focus before NPCs act.
   * Pass a distance beyond both fighters' ranges to block an attack. */
  step(distances: readonly number[] | Float64Array, bonus?: number): SquadHit[];
  snapshot(): SquadSnapshot;
  restore(saved: SquadSnapshot): void;
  reset(): void;
  dispose(): void;
}
