// Configuration and saves cross the boundary once. Every fixed tick returns
// the same small report even when no part of the chain is being rendered.
const defaults = {
  stock: 12,
  reserve: 16,
  capacity: 24,
  batch: 8,
  crew: 3,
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
  if (p[0] !== 2 || p.length !== 33 || p[1] !== p[17]) throw Error('Invalid settlement report');
  return Object.freeze({
    tick: p[1],
    stock: p[2],
    reserve: p[3],
    inTransit: p[4],
    produced: p[5],
    credits: p[6],
    quote: p[7],
    delivered: p[8],
    trips: p[9],
    detours: p[10],
    starvedTicks: p[11],
    stalled: !!p[12],
    hired: !!p[13],
    spent: p[14],
    extracted: p[15],
    consumed: p[16],
    population: p[18],
    gatherers: p[19],
    carriers: p[20],
    makers: p[21],
    idle: p[22],
    changes: p[23],
    cooperations: p[24],
    trust: p[25],
    decisions: p[26],
    checksum: p[27],
    waiting: p[28],
    remaining: p[29],
    blocked: p[29] > 0,
    elapsed: p[30],
    duration: p[31],
    bypass: !!p[32],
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
  constructor(options = {}, saved) {
    if (!options || typeof options !== 'object' || Array.isArray(options))
      throw TypeError('Expected settlement options');
    const { population = 100, seed = 1, ...rules } = options;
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
    return { version: 2, data: this.#handle.snapshot(), closure: this.#closure, hire: this.#hire };
  }
  restore(saved) {
    this.#live();
    if (
      saved?.version !== 2 ||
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
