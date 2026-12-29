// Stable names are resolved once. The hot path sends two integer commands
// per network and receives the workforce and all factory summaries together.
const defaults = { stock: 4, input: 2, output: 1, period: 60, price: 8, batch: 8 };
function integer(n, min, max, field) {
  if (!Number.isInteger(n) || n < min || n > max) throw RangeError('Invalid logistics ' + field);
  return n;
}
function read(a, ids) {
  if (a.length !== 22 + ids.length * 9) throw Error('Invalid logistics report');
  const factories = ids.map((id, i) => {
    const j = 22 + i * 9;
    return Object.freeze({
      id,
      stock: a[j],
      produced: a[j + 1],
      consumed: a[j + 2],
      delivered: a[j + 3],
      orders: a[j + 4],
      starvedTicks: a[j + 5],
      makers: a[j + 6],
      stalled: !!a[j + 7],
      queued: !!a[j + 8],
    });
  });
  return Object.freeze({
    tick: a[0],
    population: a[1],
    gatherers: a[2],
    carriers: a[3],
    makers: a[4],
    idle: a[5],
    changes: a[6],
    cooperations: a[7],
    trust: a[8],
    decisions: a[9],
    checksum: a[10],
    waiting: a[11],
    credits: a[12],
    spent: a[13],
    reserve: a[14],
    extracted: a[15],
    remaining: a[16],
    blocked: a[16] > 0,
    priority: ids[a[17]] ?? null,
    shipment:
      a[18] < 0
        ? null
        : Object.freeze({ id: ids[a[18]], quantity: a[19], elapsed: a[20], duration: a[21] }),
    factories: Object.freeze(factories),
  });
}
export class Logistics {
  #population;
  #seed;
  #config;
  #ids;
  #handle;
  #stats;
  #closure = -1;
  #priority = -2;
  constructor(
    { population = 100, seed = 1, credits = 60, travel = 120, freight = 2, factories, ...extra },
    saved,
  ) {
    this.#population = integer(population, 1, 65536, 'population');
    this.#seed = integer(seed, 0, 0xffffffff, 'seed');
    if (Object.keys(extra).length)
      throw TypeError('Unknown logistics option ' + Object.keys(extra)[0]);
    if (!Array.isArray(factories) || factories.length < 1 || factories.length > 64)
      throw RangeError('Expected 1–64 factories');
    const plans = factories.map(({ id, ...settings }) => {
      if (typeof id !== 'string' || !id || id !== id.trim()) throw TypeError('Invalid factory ID');
      for (const [key, v] of Object.entries(settings)) {
        if (!Object.hasOwn(defaults, key)) throw TypeError('Unknown factory option ' + key);
        integer(v, key === 'stock' || key === 'price' ? 0 : 1, 1_000_000, key);
      }
      return { id, ...defaults, ...settings };
    });
    this.#ids = plans.map((p) => p.id);
    if (new Set(this.#ids).size !== plans.length) throw TypeError('Duplicate factory ID');
    this.#config = JSON.stringify({
      factories: plans,
      credits: integer(credits, 0, 1_000_000, 'credits'),
      travel: integer(travel, 1, 1_000_000, 'travel'),
      freight: integer(freight, 0, 1_000_000, 'freight'),
    });
    if (saved === undefined) this.#replace('', -1, -2);
    else this.#load(saved);
  }
  #replace(saved, closure, priority) {
    const host = globalThis.__tideHost?.createSimulation?.();
    let next;
    try {
      if (!host?.createLogistics) throw Error('TIDE_MISSING_LOGISTICS: rebuild the game host');
      next = host.createLogistics(this.#population, this.#seed, this.#config, saved);
      const stats = read(next.observe(), this.#ids);
      this.#handle?.free?.();
      this.#handle = next;
      this.#stats = stats;
      this.#closure = closure;
      this.#priority = priority;
    } catch (error) {
      next?.free?.();
      throw error;
    } finally {
      host?.free?.();
    }
  }
  #live() {
    if (!this.#handle) throw Error('Logistics disposed');
  }
  get stats() {
    return this.#stats;
  }
  prioritize(id) {
    this.#live();
    const i = id === null ? -1 : this.#ids.indexOf(id);
    if (i < 0 && id !== null) throw RangeError('Unknown factory ' + id);
    this.#priority = i;
  }
  closeFor(ticks) {
    this.#live();
    this.#closure = integer(ticks, 0, 0x7fffffff, 'closure duration');
  }
  step() {
    this.#live();
    this.#stats = read(this.#handle.step(this.#closure, this.#priority), this.#ids);
    this.#closure = -1;
    this.#priority = -2;
    return this.#stats;
  }
  snapshot() {
    this.#live();
    return {
      version: 1,
      data: this.#handle.snapshot(),
      closure: this.#closure,
      priority: this.#priority,
    };
  }
  #load(saved) {
    if (saved?.version !== 1 || typeof saved.data !== 'string' || !saved.data)
      throw TypeError('Invalid logistics save');
    this.#replace(
      saved.data,
      integer(saved.closure, -1, 0x7fffffff, 'saved closure'),
      integer(saved.priority, -2, this.#ids.length - 1, 'saved priority'),
    );
  }
  restore(saved) {
    this.#live();
    this.#load(saved);
  }
  reset() {
    this.#live();
    this.#replace('', -1, -2);
  }
  dispose() {
    this.#handle?.free?.();
    this.#handle = undefined;
  }
}
