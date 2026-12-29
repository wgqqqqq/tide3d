import type { Inventory, InventorySnapshot, ResourceAmounts } from './inventory.js';

export interface RPGItem {
  name?: string;
  /** Omit to keep this item out of the shop. */
  price?: number;
  /** Default half the buy price, rounded down. Set zero for no resale, or supply a loot-only price. */
  sellPrice?: number;
  /** Gear is unique and cannot be consumed. Other items stack. */
  slot?: string;
  /** Added to attack power while equipped. */
  power?: number;
}
export interface RPGSkill {
  name?: string;
  power: number;
  /** In seconds, rounded up to a whole fixed tick. */
  cooldown?: number;
  /** ID of the item that must be equipped to cast. */
  requires?: string;
  /** Skill points needed to learn. Omit both cost and prerequisite for a starting skill. */
  cost?: number;
  /** Another skill that must be known first. Implies a cost of 1 if omitted. */
  prerequisite?: string;
}
export interface RPGReward {
  xp?: number;
  coins?: number;
  items?: Record<string, number>;
}
export interface RPGChoice {
  title?: string;
  /** Granted on completion in addition to the common quest reward. */
  reward?: RPGReward;
}
export interface RPGQuest {
  id: string;
  title?: string;
  target?: number;
  reward?: RPGReward;
  /** Pick exactly one path before advancing this objective. */
  choices?: Record<string, RPGChoice>;
}
export interface RPGOptions {
  /** A record seeds private stock. An Inventory is shared and persisted by its owner. */
  inventory?: Inventory | ResourceAmounts;
  coins?: number;
  /** Cumulative XP thresholds for levels 2, 3, etc. Each level grants one skill point. */
  levels?: readonly number[];
  items?: Record<string, RPGItem>;
  skills?: Record<string, RPGSkill>;
  /** Deterministic rewards keyed by stable, one-shot source ID. */
  drops?: Record<string, RPGReward>;
  /** Ordered objectives. Only the first unfinished quest is active. */
  quests?: readonly RPGQuest[];
}
export interface RPGSnapshot {
  coins: number;
  gear: string[];
  inventory: InventorySnapshot | null;
  equipment: Record<string, string>;
  /** Remaining fixed ticks by skill, only while cooling down. */
  cooldowns: Record<string, number>;
  quests: Record<string, number>;
  lastTrade: number;
  version: 3;
  xp: number;
  level: number;
  points: number;
  /** Purchased skills only. Starting skills are always available. */
  learned: string[];
  looted: string[];
  choices: Record<string, string>;
}
/**
 * Single-player inventory, shop and campaign. Unknown IDs and malformed arguments
 * throw. A denied action returns false (cast returns 0) and leaves state intact.
 */
export class RPG {
  constructor(options?: RPGOptions);
  /** Stackable goods only. Unique gear stays under RPG ownership. */
  readonly inventory: Inventory;
  readonly coins: number;
  readonly xp: number;
  readonly level: number;
  readonly points: number;
  readonly power: number;
  readonly current: string | null;
  /** Grant positive XP and return the number of levels gained. */
  gainXP(amount: number): number;
  learn(id: string): boolean;
  /** Includes starting skills. Equipment requirements are checked separately at cast time. */
  learned(id: string): boolean;
  /** Apply a configured drop once per source ID, including across reloads. */
  loot(id: string): boolean;
  looted(id: string): boolean;
  /** Includes the equipped copy. */
  count(id: string): number;
  give(id: string, quantity?: number): boolean;
  use(id: string, quantity?: number): boolean;
  /** Optional positive sequence numbers deduplicate retried purchases and sales. */
  buy(id: string, quantity?: number, sequence?: number): boolean;
  /** Pays half the price, rounded down per item. Refuses zero proceeds and equipped gear. */
  sell(id: string, quantity?: number, sequence?: number): boolean;
  equip(id: string): boolean;
  equipped(slot: string): string | null;
  unequip(slot: string): boolean;
  /** Returns skill power plus equipped bonuses, or zero if unavailable. */
  cast(id: string): number;
  /** Remaining fixed ticks. */
  cooldown(id: string): number;
  /** Call once per 60 Hz game tick. */
  step(): void;
  /** Commit one path for the active quest. The game supplies its completion conditions. */
  choose(id: string, choice: string): boolean;
  choice(id: string): string | null;
  /** Reaching the target grants the reward and activates the next quest atomically. */
  advance(id: string, amount?: number): boolean;
  progress(id: string): number;
  complete(id: string): boolean;
  snapshot(): RPGSnapshot;
  /** Validates the complete v3 checkpoint before replacing owned state. */
  restore(state: RPGSnapshot): void;
}
