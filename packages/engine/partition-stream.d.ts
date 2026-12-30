import type { PartitionCell, PartitionOptions, PartitionPoint, PartitionRadii } from './partition.js';

export interface PartitionRequest {
  /** A stale result will be released without mounting, even if the loader ignores cancellation. */
  readonly cancelled: boolean;
  /** Register one synchronous abort callback, e.g. () => controller.abort(). */
  onCancel(abort: () => void): void;
}

export interface PartitionStreamOptions<T, Data> extends Omit<PartitionOptions<T>, 'mount'> {
  /** Maximum unsettled loaders, including stale requests. Default 2. */
  concurrency?: number;
  /** Declared total for resident cells and loading reservations. */
  budgetBytes?: number;
  /** Charge per representation. Required when setting a byte budget. */
  bytes?: number | ((cell: PartitionCell<T>) => number);
  /** Prepare data only. A disposable result remains owned by the stream until retirement. */
  load(cell: PartitionCell<T>, request: PartitionRequest): Data | PromiseLike<Data>;
  /** Synchronously attach a new representation and return its exclusive teardown handle. */
  mount(cell: PartitionCell<T>, data: Data): { dispose(): void };
}

export interface PartitionStream {
  budgetBytes: number;
  cellAt(point: PartitionPoint): string;
  /** Schedule a view without waiting. Returns false if cell and radii are unchanged. */
  update(point: PartitionPoint, options?: PartitionRadii): boolean;
  retry(key: string): boolean;
  /** Wait for loader quiescence, including cancelled work. Inspect stats.failures for errors. */
  settled(): Promise<void>;
  readonly stats: {
    near: string[];
    far: string[];
    updates: number;
    loaded: number;
    retired: number;
    running: number;
    queued: number;
    deferred: number;
    cancelled: number;
    reservedBytes: number;
    residentBytes: number;
    bytes: number;
    budgetBytes: number;
    peakBytes: number;
    failures: { key: string; error: string }[];
    cleanupErrors: number;
    lastCleanupError: string | null;
  };
  dispose(): void;
}

/** Budgeted asynchronous streaming over the Rust static partition index. */
export function streamPartition<T extends { readonly x: number; readonly z: number }, Data>(
  options: PartitionStreamOptions<T, Data>,
): PartitionStream;
