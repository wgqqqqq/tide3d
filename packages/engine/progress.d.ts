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
}

export class Progress {
  constructor(options?: { storage?: StorageAdapter; saveKey?: string });
  readonly quests: Quests;
  /** Returns detached JSON and writes it to the configured store, if any. */
  save<T = null>(data?: T): SaveSnapshot<T>;
  /** Restores all counters together. Missing storage or slot returns undefined. */
  load<T = unknown>(snapshot?: SaveSnapshot<T>): T | undefined;
}
