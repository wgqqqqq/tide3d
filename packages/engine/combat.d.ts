interface CombatStats {
  hp: number;
  /** Absorbed before HP. Defaults to zero. */
  shield?: number;
  /** Inclusive maximum attack distance. */
  range: number;
  damage: number;
  /** Player firing period or enemy delay from impact to the next windup. */
  cooldownTicks: number;
}

export interface CombatEnemyOptions extends CombatStats {
  /** Full warning ticks before impact. Zero attacks immediately. */
  windupTicks: number;
}

export interface CombatOptions extends CombatStats {
  /** Minimum gap between hits taken. Zero allows simultaneous damage. Defaults to 30. */
  invulnerabilityTicks?: number;
  /** Immunity ticks including the dodge's first tick. Zero disables dodge. Defaults to 12. */
  dodgeTicks?: number;
  /** Minimum gap between dodge starts. Must cover dodgeTicks. Defaults to 45. */
  dodgeCooldownTicks?: number;
  /** 1–32 enemies in fixed distance order. */
  enemies: readonly CombatEnemyOptions[];
}

export interface CombatInput {
  /** May be held for automatic fire. */
  attack?: boolean;
  /** Request a dodge, normally on the press edge. Movement is controlled separately. */
  dodge?: boolean;
  /** Zero-based preferred enemy. Omit for nearest in range, -1 to shoot without a lock. */
  target?: number;
}

export interface CombatEvents {
  /** Attack accepted, even if the player missed. */
  fired: boolean;
  /** Enemy index on contact, -1 on a miss or no attack. */
  hit: number;
  /** Defeated enemy index or -1. */
  killed: number;
  /** Player damage including shield loss, capped at remaining shield plus HP. */
  hurt: number;
  /** A dodge started this tick. */
  dodged: boolean;
  /** A dodge prevented at least one attack this tick. */
  evaded: boolean;
  /** Player reached zero HP this tick. */
  died: boolean;
}

export interface CombatEnemy {
  readonly hp: number;
  readonly shield: number;
  readonly cooldownTicks: number;
  /** Warning ticks remaining. Leaving range cancels the warning. */
  readonly windupTicks: number;
  /** Zero while idle, increases to one on the last warning tick. */
  readonly charge: number;
  /** This enemy struck this tick, even if the player was immune. */
  readonly attacked: boolean;
}

/** Fixed-step player combat. All durations use whole simulation ticks. */
export class Combat {
  constructor(options: CombatOptions);
  readonly tick: number;
  readonly hp: number;
  readonly shield: number;
  readonly kills: number;
  readonly cooldownTicks: number;
  readonly invulnerabilityTicks: number;
  readonly dodgeTicks: number;
  readonly dodgeCooldownTicks: number;
  /** Current live lock after impact. -1 means no lock. */
  readonly target: number;
  /** Stable live views. Keep defeated enemies in the distance array. */
  readonly enemies: readonly CombatEnemy[];
  /** Call once per active tick. Positive infinity blocks attacks both ways. */
  step(distances: readonly number[] | Float64Array, input?: CombatInput): CombatEvents;
  dispose(): void;
}
