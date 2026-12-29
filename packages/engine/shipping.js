// Shared lifecycle for fixed-step transports. Stage inputs until the next
// tick and replace a model only after a restored report has decoded.
function integer(n, min, max, field) {
  if (!Number.isInteger(n) || n < min || n > max) throw RangeError('Invalid shipping ' + field);
  return n;
}
export function siteIndex(value, count) {
  return integer(value, -1, count - 1, 'site index');
}
export class Shipping {
  #create;
  #read;
  #ids;
  #handle;
  #stats;
  #closure = -1;
  #priority = -2;
  constructor(ids, create, read, saved) {
    this.#ids = ids;
    this.#create = create;
    this.#read = read;
    if (saved === undefined) this.#replace('', -1, -2);
    else this.#load(saved);
  }
  #replace(saved, closure, priority) {
    const host = globalThis.__tideHost?.createSimulation?.();
    let next;
    try {
      next = this.#create(host, saved);
      const stats = this.#read(next.observe());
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
    if (!this.#handle) throw Error('Shipping model disposed');
  }
  get stats() {
    return this.#stats;
  }
  prioritize(id) {
    this.#live();
    const i = id === null ? -1 : this.#ids.indexOf(id);
    if (i < 0 && id !== null) throw RangeError('Unknown destination ' + id);
    this.#priority = i;
  }
  closeFor(ticks) {
    this.#live();
    this.#closure = integer(ticks, 0, 0x7fffffff, 'closure duration');
  }
  step() {
    this.#live();
    this.#stats = this.#read(this.#handle.step(this.#closure, this.#priority));
    this.#closure = -1;
    this.#priority = -2;
    return this.#stats;
  }
  snapshot() {
    this.#live();
    return {
      version: 2,
      data: this.#handle.snapshot(),
      closure: this.#closure,
      priority: this.#priority,
    };
  }
  #load(saved) {
    if (saved?.version !== 2 || typeof saved.data !== 'string' || !saved.data)
      throw TypeError('Invalid shipping save');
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
