import { regions } from './regions.js';

function size(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw RangeError('Expected nonnegative byte count');
  return bytes;
}

function cleanup(leases) {
  const errors = [];
  for (const lease of leases) {
    try {
      lease.dispose();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Asset cleanup failed');
}

// Definitions form a DAG: a loader may name only handles already in this stream.
// A cached parent holds leases on its dependencies even while the parent is idle.
export class AssetStream {
  #budget;
  #bytes = 0;
  #entries = new Map();
  #idle = new Set();
  #closed = false;
  #trimming = false;
  #evictions = 0;

  constructor({ budgetBytes = Number.MAX_SAFE_INTEGER } = {}) {
    this.#budget = size(budgetBytes);
  }
  get budgetBytes() {
    return this.#budget;
  }
  set budgetBytes(bytes) {
    this.#budget = size(bytes);
    this.#trim();
  }
  get stats() {
    let ready = 0,
      loading = 0,
      pinned = 0;
    for (const entry of this.#entries.values()) {
      if (entry.ready) {
        ready++;
        if (entry.refs) pinned++;
      } else if (entry.pending) loading++;
    }
    return {
      ready,
      loading,
      pinned,
      bytes: this.#bytes,
      budgetBytes: this.#budget,
      evictions: this.#evictions,
    };
  }

  define(key, load, { bytes = 0, needs = [], dispose = (value) => value?.dispose?.() } = {}) {
    if (this.#closed) throw Error('Asset stream is closed');
    if (typeof key !== 'string' || !key || this.#entries.has(key))
      throw Error('Invalid or duplicate asset: ' + key);
    if (typeof load !== 'function' || typeof dispose !== 'function')
      throw TypeError('Expected asset loader and disposer');
    const dependencies = Array.from(needs);
    if (!dependencies.every((ref) => ref && this.#entries.get(ref.key)?.handle === ref)) {
      throw Error('Unknown asset dependency for ' + key);
    }
    const handle = Object.freeze({
      key,
      acquire: () => this.#acquire(entry),
      preload: async () => (await this.#acquire(entry)).dispose(),
    });
    const entry = { handle, bytes: size(bytes), load, dependencies, dispose, refs: 0 };
    this.#entries.set(key, entry);
    return handle;
  }

  async #load(entry) {
    // Let all siblings settle before unwinding, including slower successful ones.
    const results = await Promise.allSettled(entry.dependencies.map((dep) => dep.acquire()));
    const leases = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    try {
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      if (this.#closed) throw Error('Asset stream is closed');
      const value = await entry.load(...leases.map((lease) => lease.value));
      entry.ready = { value, leases };
      this.#bytes += entry.bytes;
    } catch (error) {
      cleanup(leases);
      throw error;
    } finally {
      entry.pending = undefined;
    }
  }

  async #acquire(entry) {
    if (this.#closed) throw Error('Asset stream is closed');
    entry.refs++;
    this.#idle.delete(entry);
    let held = true;
    const dispose = () => {
      if (!held) return;
      held = false;
      if (--entry.refs === 0 && entry.ready) {
        this.#idle.add(entry);
        this.#trim();
      }
    };
    try {
      if (!entry.ready) await (entry.pending ??= this.#load(entry));
      if (this.#closed) throw Error('Asset stream is closed');
      return { value: entry.ready.value, dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  #trim() {
    if (this.#trimming) return;
    this.#trimming = true;
    const errors = [];
    try {
      while (this.#idle.size && (this.#closed || this.#bytes > this.#budget)) {
        const entry = this.#idle.values().next().value;
        this.#idle.delete(entry);
        const { value, leases } = entry.ready;
        entry.ready = undefined;
        this.#bytes -= entry.bytes;
        this.#evictions++;
        try {
          entry.dispose(value);
        } catch (err) {
          errors.push(err);
        }
        try {
          cleanup(leases);
        } catch (err) {
          errors.push(err);
        }
      }
    } finally {
      this.#trimming = false;
    }
    if (errors.length) throw new AggregateError(errors, 'Asset eviction failed');
  }

  regions(level, options) {
    if (this.#closed) throw Error('Asset stream is closed');
    return level.own(
      regions(this, level, options, (ref) => ref && this.#entries.get(ref.key)?.handle === ref),
    );
  }

  slot(level) {
    if (this.#closed) throw Error('Asset stream is closed');
    let generation = 0,
      closed = false,
      current;
    const release = (old) => {
      if (old) cleanup([old.instance, old.lease]);
    };
    const slot = {
      get current() {
        return current?.instance;
      },
      get key() {
        return current?.key;
      },
      show: async (ref) => {
        if (closed || this.#closed) throw Error('Scene slot is closed');
        if (!ref || this.#entries.get(ref.key)?.handle !== ref) throw Error('Unknown scene');
        const request = ++generation;
        if (ref.key === current?.key && !current.instance.disposed) return current.instance;
        let lease;
        try {
          lease = await ref.acquire();
          if (request !== generation || this.#closed) return;
          // Mount before releasing the previous scene, so a bad layout cannot blank the screen.
          const instance = lease.value.spawn(level);
          const old = current;
          current = { instance, lease, key: ref.key };
          lease = undefined;
          release(old);
          return instance;
        } catch (error) {
          if (request === generation && !this.#closed) throw error;
        } finally {
          lease?.dispose();
        }
      },
      clear() {
        generation++;
        const old = current;
        current = undefined;
        release(old);
      },
      dispose() {
        closed = true;
        slot.clear();
      },
    };
    return level.own(slot);
  }

  dispose() {
    this.#closed = true;
    this.#trim();
  }
}
