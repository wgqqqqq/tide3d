export interface SquadMember {
  id: string;
  hp: number;
  damage: number;
  /** Attack period in seconds, rounded up to whole simulation ticks. */
  cooldown: number;
  range: number;
  /** Declaring any role enables threat for that team. Tank damage draws 4x threat by default. */
  role?: 'damage' | 'tank' | 'healer';
  /** Effective healing per action, healer only. Defaults to damage. */
  heal?: number;
  /** Tank only. Threat per point of damage, an unsigned integer. Defaults to 4. */
  threatMultiplier?: number;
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
  /** Present in battles with roles. Target remains the opponent, even while healing. */
  role?: SquadMember['role'];
  threat?: number;
  /** Cumulative effective healing, excluding overheal. */
  healing?: number;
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
  /** Zero on a healing event. */
  damage: number;
  /** Actual amount restored. Omitted on damage. */
  heal?: number;
}
/** Small skirmish with 1–32 fighters per side. IDs must be unique and cannot be 'player'. */
export class Squad {
  constructor(options: SquadOptions);
  readonly status: SquadStatus;
  /** Advance one fixed tick. Distances use ally rows and enemy columns.
   * Optional player damage strikes the team's in-range focus before NPCs act.
   * Pass a distance beyond both fighters' ranges to block an attack.
   * Optionally pass one friendly distance row per healer (allies then enemies,
   * in roster order), otherwise all teammates are in healing range. */
  step(
    distances: readonly number[] | Float64Array,
    bonus?: number,
    healingDistances?: readonly number[] | Float64Array,
  ): SquadHit[];
  snapshot(): SquadSnapshot;
  restore(saved: SquadSnapshot): void;
  reset(): void;
  dispose(): void;
}
