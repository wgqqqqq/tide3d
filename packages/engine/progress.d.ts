/** Optional synchronous string store, compatible with localStorage. */
export interface StorageAdapter {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
}

/** Optional synchronous checkpoint owner. Validate before mutating. Both
 * initial() and snapshot() must return JSON accepted by restore(). */
export interface ProgressSource {
  initial(): unknown;
  snapshot(): unknown;
  restore(value: unknown): void;
}

export interface SaveSnapshot<T = unknown> {
  version: 2;
  progress?: unknown;
  data: T;
  /** Optional component snapshots, keyed by level name and persistent ID. */
  levels?: Record<string, Record<string, unknown>>;
}

export class Progress {
  constructor(options?: { storage?: StorageAdapter; saveKey?: string; progress?: ProgressSource });
  readonly progress?: ProgressSource;
  /** Returns detached JSON and writes it to the configured store, if any. */
  save<T = null>(data?: T): SaveSnapshot<T>;
  /** Restores optional progress and selects component data for the next level build. Missing slot returns undefined. */
  load<T = unknown>(snapshot?: SaveSnapshot<T>): T | undefined;
  loadOr<T>(initial: T): T;
  restart<T>(initial: T): T;
}
