/** All quantities are integers. Durations are fixed 60 Hz ticks. */
export interface SettlementOptions {
  /** Number of autonomous workers, 1–65,536. Default 100. */
  population?: number;
  seed?: number;
  /** Initial destination stock and source reserve; each bounded by capacity. */
  stock?: number;
  reserve?: number;
  capacity?: number;
  /** Unit load possible with a full crew. */
  batch?: number;
  /** Carriers required to move a full batch. Default 3. */
  crew?: number;
  /** Consume input to produce output every period. */
  input?: number;
  output?: number;
  period?: number;
  /** Normal and alternate transit durations. */
  travel?: number;
  detour?: number;
  /** One-off crew contract, per-detour freight, unit sale price, initial budget. */
  hireCost?: number;
  freight?: number;
  price?: number;
  credits?: number;
}
export type SettlementStats = Readonly<{
  tick: number;
  stock: number;
  reserve: number;
  inTransit: number;
  produced: number;
  credits: number;
  quote: number;
  delivered: number;
  trips: number;
  detours: number;
  starvedTicks: number;
  stalled: boolean;
  hired: boolean;
  spent: number;
  extracted: number;
  consumed: number;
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
  remaining: number;
  blocked: boolean;
  elapsed: number;
  duration: number;
  bypass: boolean;
}>;
export interface SettlementSave {
  version: 2;
  data: string;
  closure: number;
  hire: boolean;
}
/** A source, a consumer and a freight link shared by all views of a region. */
export class Settlement {
  constructor(options?: SettlementOptions, saved?: SettlementSave);
  readonly stats: SettlementStats;
  /** Queue a closure for the next step, or reopen with zero. */
  closeFor(ticks: number): void;
  /** Buy permanent access to the alternate route if affordable. */
  hire(): void;
  /** Omit this call when using addSettlement(). */
  step(): SettlementStats;
  reset(): void;
  snapshot(): SettlementSave;
  restore(saved: SettlementSave): void;
  dispose(): void;
}
