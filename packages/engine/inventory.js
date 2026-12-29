// Amounts are independent of item definitions, prices, recipes and occupancy.
// The public operations accept plain records so a recipe can also be a cost.
function name(key) {
  if (typeof key !== 'string' || !key.trim()) throw TypeError('Invalid resource name');
  return key;
}
function entries(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw TypeError('Expected a resource record');
  const rows = Object.entries(value);
  for (const [id, n] of rows) {
    name(id);
    if (!Number.isSafeInteger(n) || n < 0) throw RangeError('Invalid quantity for ' + id);
  }
  return rows.filter(([, n]) => n !== 0);
}

export function resourceAmounts(value) {
  return Object.freeze(Object.fromEntries(entries(value)));
}

export class Inventory {
  #amounts;
  #lastTransfer = 0;
  #busy = false;

  constructor(initial = {}) {
    this.#amounts = new Map(entries(initial));
  }
  count(id) {
    return this.#amounts.get(name(id)) ?? 0;
  }
  has(cost) {
    return entries(cost).every(([id, n]) => this.count(id) >= n);
  }
  #available() {
    if (this.#busy) throw Error('Inventory is in use');
  }
  #plan(rows, sign) {
    this.#available();
    const changes = [];
    for (const [id, n] of rows) {
      const next = (this.#amounts.get(id) ?? 0) + sign * n;
      if (next < 0) return;
      if (!Number.isSafeInteger(next)) throw RangeError('Resource overflow for ' + id);
      changes.push([id, next]);
    }
    return changes;
  }
  #commit(changes) {
    for (const [id, amount] of changes) {
      if (amount) this.#amounts.set(id, amount);
      else this.#amounts.delete(id);
    }
  }
  // Validate before invoking a synchronous effect such as attaching a model.
  // No balances change on failure. The caller owns cleanup of its effect.
  #apply(amounts, sign, effect) {
    const changes = this.#plan(entries(amounts), sign);
    if (!changes) return false;
    if (effect !== undefined) {
      this.#busy = true;
      try {
        const result = effect();
        if (typeof result?.then === 'function') {
          result.catch?.(() => {});
          throw TypeError('Expected synchronous effect');
        }
      } finally {
        this.#busy = false;
      }
    }
    this.#commit(changes);
    return true;
  }
  grant(amounts, effect) {
    this.#apply(amounts, 1, effect);
  }
  spend(cost, effect) {
    return this.#apply(cost, -1, effect);
  }
  transferTo(target, amounts, sequence) {
    if (!(target instanceof Inventory) || target === this)
      throw TypeError('Expected another inventory');
    const rows = entries(amounts);
    if (!rows.length) throw RangeError('Empty transfer');
    if (sequence !== undefined) {
      if (!Number.isSafeInteger(sequence) || sequence < 1)
        throw RangeError('Invalid transfer sequence');
      if (sequence <= this.#lastTransfer) return false;
    }
    const debit = this.#plan(rows, -1);
    if (!debit) return false;
    const credit = target.#plan(rows, 1);
    this.#commit(debit);
    target.#commit(credit);
    if (sequence !== undefined) this.#lastTransfer = sequence;
    return true;
  }
  snapshot() {
    return {
      version: 1,
      amounts: Object.fromEntries(this.#amounts),
      lastTransfer: this.#lastTransfer,
    };
  }
  restore(saved) {
    const { version, amounts, lastTransfer } = saved ?? {};
    if (version !== 1 || !Number.isSafeInteger(lastTransfer) || lastTransfer < 0)
      throw TypeError('Invalid inventory snapshot');
    const next = new Map(entries(amounts));
    this.#available();
    this.#amounts = next;
    this.#lastTransfer = lastTransfer;
  }
}

// Only the owner serializes a store. Borrowers never replay balances when
// reloading their own state or moving through streaming boundaries.
export function inventoryBinding(value) {
  const borrowed = value instanceof Inventory;
  const inventory = borrowed ? value : new Inventory(value);
  return {
    inventory,
    snapshot: () => (borrowed ? null : inventory.snapshot()),
    restore(saved) {
      if (borrowed !== (saved === null)) throw Error('Inventory ownership mismatch');
      if (!borrowed) inventory.restore(saved);
    },
  };
}
