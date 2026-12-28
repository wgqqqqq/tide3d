export interface RPGItem {
  name?: string;
  /** Omit to keep this item out of the shop. */
  price?: number;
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
  /** ID of the item that must be equipped. */
  requires?: string;
}
export interface RPGQuest {
  id: string;
  title?: string;
  target?: number;
  reward?: { coins?: number; items?: Record<string, number> };
}
export interface RPGOptions {
  coins?: number;
  items?: Record<string, RPGItem>;
  skills?: Record<string, RPGSkill>;
  /** Ordered objectives. Only the first unfinished quest is active. */
  quests?: readonly RPGQuest[];
}
export interface RPGSnapshot {
  version: 1;
  coins: number;
  items: Record<string, number>;
  equipment: Record<string, string>;
  /** Remaining fixed ticks by skill, only while cooling down. */
  cooldowns: Record<string, number>;
  quests: Record<string, number>;
  lastTrade: number;
}
/**
 * Single-player inventory, shop and campaign. Unknown IDs and malformed arguments
 * throw. A denied action returns false (cast returns 0) and leaves state intact.
 */
export class RPG {
  constructor(options?: RPGOptions);
  readonly coins: number;
  readonly power: number;
  readonly current: string | null;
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
  /** Reaching the target grants the reward and activates the next quest atomically. */
  advance(id: string, amount?: number): boolean;
  progress(id: string): number;
  complete(id: string): boolean;
  snapshot(): RPGSnapshot;
  /** Load against the same definitions. Throws on an invalid checkpoint. */
  restore(state: RPGSnapshot): void;
}
