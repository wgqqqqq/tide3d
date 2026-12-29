// Configuration and saves cross the boundary once. Every fixed tick returns
// the same small report even when no part of the chain is being rendered.
const defaults = {
  stock: 12,
  reserve: 16,
  capacity: 24,
  batch: 8,
  input: 2,
  output: 1,
  period: 60,
  travel: 60,
  detour: 84,
  hireCost: 20,
  freight: 2,
  price: 8,
  credits: 60,
};
function integer(x, max, label) {
  if (!Number.isInteger(x) || x < 0 || x > max) throw RangeError('Invalid ' + label);
  return x;
}
function read(p) {
  if (p.length !== 32 || p[0] !== p[16]) throw Error('Invalid settlement report');
  return Object.freeze({
    tick: p[0],
    stock: p[1],
    reserve: p[2],
    inTransit: p[3],
    produced: p[4],
    credits: p[5],
    quote: p[6],
    delivered: p[7],
    trips: p[8],
    detours: p[9],
    starvedTicks: p[10],
    stalled: !!p[11],
    hired: !!p[12],
    spent: p[13],
    extracted: p[14],
    consumed: p[15],
    population: p[17],
    gatherers: p[18],
    carriers: p[19],
    makers: p[20],
    idle: p[21],
    changes: p[22],
    cooperations: p[23],
    trust: p[24],
    decisions: p[25],
    checksum: p[26],
    waiting: p[27],
    remaining: p[28],
    blocked: p[28] > 0,
    elapsed: p[29],
    duration: p[30],
    bypass: !!p[31],
  });
}
export class Settlement {
  #population;
  #seed;
  #config;
  #handle;
  #stats;
  #closure = -1;
  #hire = false;
  constructor({ population = 100, seed = 1, ...rules } = {}, saved) {
    this.#population = integer(population, 65536, 'population');
    if (!population) throw RangeError('Invalid population');
    this.#seed = integer(seed, 0xffffffff, 'seed');
    for (const [key, value] of Object.entries(rules)) {
      if (!Object.hasOwn(defaults, key)) throw TypeError('Unknown settlement option ' + key);
      integer(value, 1_000_000, key);
    }
    this.#config = JSON.stringify({ ...defaults, ...rules });
    this.#replace('', -1, false);
    if (saved !== undefined) {
      try {
        this.restore(saved);
      } catch (e) {
        this.dispose();
        throw e;
      }
    }
  }
  #replace(saved, closure, hire) {
    const host = globalThis.__tideHost?.createSimulation?.();
    let next;
    try {
      if (!host?.createSettlement) throw Error('TIDE_MISSING_SETTLEMENT: rebuild the game host');
      next = host.createSettlement(this.#population, this.#seed, this.#config, saved);
      const stats = read(next.observe());
      this.#handle?.free?.();
      this.#handle = next;
      this.#stats = stats;
      this.#closure = closure;
      this.#hire = hire;
    } catch (e) {
      next?.free?.();
      throw e;
    } finally {
      host?.free?.();
    }
  }
  #live() {
    if (!this.#handle) throw Error('Settlement disposed');
  }
  get stats() {
    return this.#stats;
  }
  closeFor(ticks) {
    this.#live();
    this.#closure = integer(ticks, 0x7fffffff, 'closure duration');
  }
  hire() {
    this.#live();
    this.#hire = true;
  }
  step() {
    this.#live();
    this.#stats = read(this.#handle.step(this.#closure, this.#hire));
    this.#closure = -1;
    this.#hire = false;
    return this.#stats;
  }
  reset() {
    this.#live();
    this.#replace('', -1, false);
  }
  snapshot() {
    this.#live();
    return { version: 1, data: this.#handle.snapshot(), closure: this.#closure, hire: this.#hire };
  }
  restore(saved) {
    this.#live();
    if (
      saved?.version !== 1 ||
      typeof saved.data !== 'string' ||
      !saved.data ||
      typeof saved.hire !== 'boolean' ||
      !Number.isInteger(saved.closure) ||
      saved.closure < -1 ||
      saved.closure > 0x7fffffff
    )
      throw TypeError('Invalid settlement snapshot');
    this.#replace(saved.data, saved.closure, saved.hire);
  }
  dispose() {
    this.#handle?.free?.();
    this.#handle = undefined;
  }
}
