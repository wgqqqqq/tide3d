/** Optional synchronous string store, compatible with localStorage. */
export interface StorageAdapter {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
}

/** Declare the same goals before loading a save. The game owns their targets. */
export interface Quests {
  /** A positive integer target defaults to one. */
  add(id: string, options?: { target?: number }): this;
  /** Add a non-negative integer and return the new count, capped at the target. */
  advance(id: string, amount?: number): number;
  get(id: string): number;
  complete(id: string): boolean;
  snapshot(): Record<string, number>;
}

export interface SaveSnapshot<T = unknown> {
  version: 1;
  quests: Record<string, number>;
  data: T;
  /** Optional component snapshots, keyed by level name and persistent ID. */
  levels?: Record<string, Record<string, unknown>>;
}

export class Progress {
  constructor(options?: { storage?: StorageAdapter; saveKey?: string });
  readonly quests: Quests;
  /** Returns detached JSON and writes it to the configured store, if any. */
  save<T = null>(data?: T): SaveSnapshot<T>;
  /** Restores counters and selects component data for the next level build. Missing slot returns undefined. */
  load<T = unknown>(snapshot?: SaveSnapshot<T>): T | undefined;
  loadOr<T>(initial: T): T;
  restart<T>(initial: T): T;
}
