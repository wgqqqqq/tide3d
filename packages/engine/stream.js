import { regions } from './regions.js';
import { Resource, disposeAll } from './resource.js';

function size(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0)
    throw RangeError('Expected nonnegative byte count');
  return bytes;
}

function drop(value) {
  return value?.dispose?.();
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
        if (entry.ready.resource.active || entry.waiters) pinned++;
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

  define(key, load, { bytes = 0, needs = [], dispose, borrowed = false } = {}) {
    if (this.#closed) throw Error('Asset stream is closed');
    if (typeof key !== 'string' || !key || this.#entries.has(key))
      throw Error('Invalid or duplicate asset: ' + key);
    if (
      typeof load !== 'function' ||
      typeof borrowed !== 'boolean' ||
      (dispose !== undefined && (borrowed || typeof dispose !== 'function'))
    )
      throw TypeError('Expected a loader and either borrowing or an owned disposer');
    const dependencies = Array.from(needs);
    if (!dependencies.every((ref) => ref && this.#entries.get(ref.key)?.handle === ref)) {
      throw Error('Unknown asset dependency for ' + key);
    }
    const handle = Object.freeze({
      key,
      acquire: (scope) => this.#acquire(entry, scope),
      preload: async () => (await this.#acquire(entry)).dispose(),
    });
    const entry = {
      handle,
      bytes: size(bytes),
      load,
      dependencies,
      dispose: borrowed ? undefined : (dispose ?? drop),
      waiters: 0,
    };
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
      entry.ready = { resource: new Resource(value, entry.dispose), leases };
      this.#bytes += entry.bytes;
    } catch (error) {
      disposeAll(leases, 'Asset load and dependency cleanup failed', error);
    } finally {
      entry.pending = undefined;
    }
  }

  // Waiters protect a just-loaded result until each request has either
  // acquired its own lease or observed shutdown. Stale leases lose read access.
  async #acquire(entry, scope) {
    if (this.#closed) throw Error('Asset stream is closed');
    entry.waiters++;
    this.#idle.delete(entry);
    try {
      if (!entry.ready) await (entry.pending ??= this.#load(entry));
    } finally {
      entry.waiters--;
    }
    const idle = () => {
      if (!entry.waiters) {
        this.#idle.add(entry);
        this.#trim();
      }
    };
    const lease = entry.ready.resource.acquire(idle);
    try {
      if (this.#closed) throw Error('Asset stream is closed');
      if (scope !== undefined) scope.own(lease);
      return lease;
    } catch (error) {
      disposeAll([lease], 'Lease rejected and cleanup failed', error);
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
        const { resource, leases } = entry.ready;
        entry.ready = undefined;
        this.#bytes -= entry.bytes;
        this.#evictions++;
        try {
          disposeAll([resource, ...leases], 'Asset cleanup failed');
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
      regions(
        () => this.#slot(level),
        options,
        (ref) => !this.#closed && ref && this.#entries.get(ref.key)?.handle === ref,
      ),
    );
  }

  slot(level) {
    return level.own(this.#slot(level));
  }

  #slot(level) {
    if (this.#closed) throw Error('Asset stream is closed');
    let generation = 0,
      closed = false,
      current;
    const release = (old) => {
      if (old) disposeAll([old.instance, old.lease], 'Scene slot cleanup failed');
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
        } catch (error) {
          if (request === generation && !this.#closed) throw error;
          return;
        }
        if (request !== generation || this.#closed) return lease.dispose();
        // Mount before releasing the previous scene. A callback during spawn
        // may have cleared this slot or moved the level to another generation.
        let instance;
        try {
          instance = lease.value.spawn(level, () => {
            // Manual instance retirement must also relinquish its slot.
            if (current?.lease !== lease) return;
            current = undefined;
            lease.dispose();
          });
        } catch (error) {
          disposeAll([lease], 'Scene mount and release failed', error);
        }
        if (request !== generation || this.#closed) return release({ instance, lease });
        const old = current;
        current = { instance, lease, key: ref.key };
        release(old);
        if (current?.instance === instance) return instance;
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
    return slot;
  }

  dispose() {
    this.#closed = true;
    this.#trim();
  }
}
