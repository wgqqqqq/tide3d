// A fixed-step receipt ledger. Motion may come from a network, a controller
// or another simulation. Never poll a rendered mesh to decide when to credit.
import { networkSource } from './lifecycle.js';

function id(value) {
  if (typeof value !== 'string' || !value) throw TypeError('Expected a delivery ID');
  return value;
}

export class Delivery {
  #plan;
  #ledger;

  constructor(plan, saved) {
    this.#plan = JSON.stringify(plan);
    this.#replace(saved);
  }

  #replace(saved) {
    if (saved !== undefined && (typeof saved !== 'string' || !saved))
      throw TypeError('Invalid delivery snapshot');
    const host = globalThis.__tideHost?.createSimulation?.();
    try {
      if (!host?.createDelivery) throw Error('TIDE_MISSING_DELIVERY: rebuild the Tide3D host');
      const next = host.createDelivery(this.#plan, saved ?? '');
      this.#ledger?.free();
      this.#ledger = next;
    } finally {
      host?.free?.();
    }
  }

  #live() {
    if (!this.#ledger) throw Error('Delivery disposed');
    return this.#ledger;
  }

  observe(tick, order, carrier, { x, z }) {
    if (!Number.isSafeInteger(tick) || tick < 1 || !Number.isFinite(x) || !Number.isFinite(z))
      throw RangeError('Expected a positive fixed tick and finite XZ position');
    return this.#live().observe(tick, id(order), id(carrier), x, z);
  }

  observeNetwork(flow) {
    const ledger = this.#live();
    if (!ledger.observeNetwork) throw Error('TIDE_MISSING_DELIVERY_NETWORK: rebuild the Tide3D host');
    if (!flow?.[networkSource]) throw TypeError('Expected a named NetworkFlow');
    return ledger.observeNetwork(flow[networkSource]());
  }

  stock(site) {
    return this.#live().stock(id(site));
  }

  arrival(order) {
    return this.#live().arrival(id(order)) || undefined;
  }

  assertAt(tick) {
    if (!Number.isSafeInteger(tick) || tick < 0)
      throw RangeError('Expected a non-negative fixed tick');
    this.#live().assertAt(tick);
  }

  snapshot() {
    return this.#live().snapshot();
  }

  restore(saved) {
    this.#live();
    if (saved === undefined) throw TypeError('Expected a delivery snapshot');
    this.#replace(saved);
  }

  dispose() {
    this.#ledger?.free();
    this.#ledger = undefined;
  }
}
