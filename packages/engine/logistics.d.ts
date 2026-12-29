/** Integer quantities. All durations use 60 Hz fixed ticks. */
export interface LogisticsSiteOptions {
  id: string;
  stock?: number;
  batch?: number;
  /** Lower ranks win ties, then IDs in ascending order. */
  rank?: number;
  input?: number;
  output?: number;
  period?: number;
  price?: number;
}
export interface LogisticsOptions {
  sites: readonly LogisticsSiteOptions[];
  /** Initial stock and maximum quantity at the source. */
  capacity?: number;
  /** Maximum consecutive priority orders when others wait. Zero disables priority. */
  burst?: number;
  population?: number;
  seed?: number;
  credits?: number;
  travel?: number;
  freight?: number;
}
export type LogisticsSiteStats = Readonly<{
  id: string;
  stock: number;
  produced: number;
  consumed: number;
  delivered: number;
  orders: number;
  starvedTicks: number;
  makers: number;
  stalled: boolean;
  queued: boolean;
}>;
export type LogisticsStats = Readonly<{
  tick: number;
  population: number;
  gatherers: number;
  carriers: number;
  makers: number;
  idle: number;
  changes: number;
  cooperations: number;
  trust: number;
  decisions: number;
  checksum: number;
  waiting: number;
  credits: number;
  spent: number;
  reserve: number;
  extracted: number;
  remaining: number;
  priority: string | null;
  blocked: boolean;
  shipment: Readonly<{ id: string; quantity: number; elapsed: number; duration: number }> | null;
  sites: readonly LogisticsSiteStats[];
}>;
export type LogisticsSave = Readonly<{
  version: 2;
  data: string;
  closure: number;
  priority: number;
}>;
/** Sites share one vehicle, one workforce, a depot and a cash balance. */
export class Logistics {
  constructor(options: LogisticsOptions, saved?: LogisticsSave);
  readonly stats: LogisticsStats;
  /** Queue a preference for future departures. Null returns to oldest request first. */
  prioritize(id: string | null): void;
  /** Block new trips for N ticks starting next step. Zero reopens. */
  closeFor(ticks: number): void;
  /** Omit this call with addLogistics(), which owns stepping and persistence. */
  step(): LogisticsStats;
  reset(): void;
  snapshot(): LogisticsSave;
  restore(saved: LogisticsSave): void;
  dispose(): void;
}
