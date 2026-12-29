export interface TrafficOptions {
  /** Independent agents, 0 through 65,536. Each circuit holds up to 24. */
  count: number;
  origin?: readonly [number, number, number];
  /** Uniform scale for both the circuit and the instance transforms. */
  scale?: number;
  /** Number of mirrored circuit pairs in each overflow row. Default 16. */
  pairsPerRow?: number;
}

export interface TrafficStats {
  readonly tick: number;
  readonly active: number;
  readonly moving: number;
  /** Cumulative arrivals. Use as an idempotent settlement cursor. */
  readonly deliveries: number;
  /** Arrivals on the last completed tick. */
  readonly delivered: number;
  /** Cumulative decisions to take the alternate branch. */
  readonly detours: number;
  /** Agents constrained by a leading vehicle on the last tick. */
  readonly yielding: number;
  readonly checksum: number;
}

/** A fixed-step, mirrored road circuit simulation. Local -Z is forward. */
export class MirroredCircuit {
  constructor(options: TrafficOptions, saved?: readonly number[]);
  readonly stats: TrafficStats;
  /** Column-major render snapshot. Read the current view after every step. */
  readonly matrices: Float32Array;
  /** Advance 1/60 s. Closing the primary branch redirects new arrivals only. */
  step(closed?: boolean): TrafficStats;
  snapshot(): number[];
  dispose(): void;
}

// Backwards-compatible name for the original v1 preset.
export { MirroredCircuit as Traffic };
