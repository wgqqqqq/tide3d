import type { NetworkFlow } from './network.js';

export interface DeliveryPlan {
  readonly sites: readonly {
    id: string;
    x: number;
    z: number;
    radius: number;
    stock?: number;
  }[];
  readonly orders: readonly {
    id: string;
    carrier: string;
    from: string;
    to: string;
    quantity: number;
  }[];
}

/** One manifest of reserved loads. Preserve IDs across reloads and view changes. */
export class Delivery {
  constructor(plan: DeliveryPlan, saved?: string);
  /** Submit the committed position each fixed tick. True only on first receipt. */
  observe(tick: number, order: string, carrier: string, position: { x: number; z: number }): boolean;
  /** Observe all pending carriers by persistent ID, including off-screen vehicles.
   * Call once per fixed step. Returns the number of new receipts. */
  observeNetwork(flow: NetworkFlow): number;
  stock(site: string): number;
  arrival(order: string): number | undefined;
  /** Throw on future receipts or missing samples for pending orders at this fixed step. */
  assertAt(tick: number): void;
  /** Store alongside the movement checkpoint for the same tick. */
  snapshot(): string;
  restore(saved: string): void;
  dispose(): void;
}
