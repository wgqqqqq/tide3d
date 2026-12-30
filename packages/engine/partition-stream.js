import { WorldPartition } from './partition.js';
import { Resource, disposeAll, syncAsset } from './resource.js';

function size(value) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw RangeError('Expected nonnegative partition byte count');
  return value;
}

function distance({ cell }, x, z) {
  return Math.max(Math.abs(cell.x - x), Math.abs(cell.z - z));
}

function describe(error) {
  try {
    return String(error) || 'Partition operation failed';
  } catch {
    return 'Partition operation failed';
  }
}

// WorldPartition owns demand descriptors only. This keeps the Rust diff,
// rollback on invalid descriptors and same-cell fast path shared with sync views.
// Demand, in-flight preparation and published resources have different lifetimes.
export function streamPartition({ concurrency = 2, budgetBytes, bytes, load, mount, ...options }) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw RangeError('Expected positive partition concurrency');
  if (typeof load !== 'function' || typeof mount !== 'function')
    throw TypeError('Expected partition load and mount callbacks');
  if (budgetBytes !== undefined && bytes === undefined)
    throw TypeError('Expected bytes per cell for a budgeted partition');
  if (bytes !== undefined && typeof bytes !== 'function') size(bytes);
  let budget = size(budgetBytes === undefined ? Number.MAX_SAFE_INTEGER : budgetBytes);
  const wanted = new Set(), live = new Map(), jobs = new Set();
  const index = new WorldPartition({
    ...options,
    mount(cell) {
      const charge = typeof bytes === 'function' ? size(bytes(cell)) : (bytes ?? 0);
      const row = { cell, charge };
      wanted.add(row);
      return { dispose: () => wanted.delete(row) };
    },
  });
  let focus, queue = [], cursor = 0, deferred = 0;
  let reserved = 0, resident = 0, peak = 0;
  let loaded = 0, retired = 0, cancelled = 0;
  let cleanupErrors = 0, lastCleanupError = null;
  let busy = false, closed = false, idle, notify;

  function enter() {
    if (busy || closed) throw Error('Partition stream disposed or busy');
    busy = true;
  }

  // Failures during teardown do not strand the other owners, stop the pump,
  // or create an unobserved rejected Promise in the native host.
  function drop(owners) {
    try {
      disposeAll(owners, 'Partition cleanup failed');
    } catch (error) {
      cleanupErrors++;
      lastCleanupError = describe(error.errors?.[0] ?? error);
    }
  }
  function release(entry) {
    resident -= entry.charge;
    retired++;
    drop(entry.owners);
  }
  function cancel(job) {
    if (job.cancelled) return;
    job.cancelled = true;
    job.row.job = undefined;
    cancelled++;
    if (job.abort) drop([{ dispose: job.abort }]);
    job.abort = undefined;
  }

  function schedule() {
    const [x, z] = focus.split(',').map(Number);
    const ordered = Array.from(wanted).sort((a, b) =>
      distance(a, x, z) - distance(b, x, z) || a.cell.x - b.cell.x || a.cell.z - b.cell.z);
    // Reserve the final working set first. Keep an old tier during replacement
    // only if both representations fit. No stale request may bypass the cap.
    const admitted = new Map();
    let slack = budget;
    for (const row of ordered) {
      if (row.charge > slack) continue;
      admitted.set(row.cell.key, row);
      slack -= row.charge;
    }
    deferred = wanted.size - admitted.size;
    for (const job of jobs) {
      if (admitted.get(job.row.cell.key) !== job.row) cancel(job);
    }
    for (const [key, entry] of live) {
      const next = admitted.get(key);
      if (next?.cell.detail === entry.detail) {
        // A rapid tier round-trip can return with a new byte estimate.
        // Retire before reloading: never mount the same key and tier twice.
        if (next.charge === entry.charge) continue;
      } else if (next && entry.charge <= slack) {
        slack -= entry.charge;
        continue;
      }
      live.delete(key);
      release(entry);
    }
    queue = [];
    cursor = 0;
    for (const row of admitted.values()) {
      if (!row.error && !row.job && live.get(row.cell.key)?.detail !== row.cell.detail)
        queue.push(row);
    }
    pump();
  }

  function finish(job, ok, data) {
    const { row } = job;
    jobs.delete(job);
    job.abort = undefined;
    if (row.job === job) row.job = undefined;
    reserved -= row.charge;
    if (!ok) {
      if (!job.cancelled) row.error = describe(data);
      return;
    }
    const owners = [];
    try {
      if (typeof data?.dispose === 'function')
        owners.push(new Resource(data, (item) => item.dispose()));
      if (job.cancelled) return drop(owners);
      const handle = syncAsset(mount(row.cell, data));
      if (typeof handle?.dispose !== 'function')
        throw TypeError('Partition mount must return a disposable object');
      owners.unshift(new Resource(handle, (item) => item.dispose()));
    } catch (error) {
      drop(owners);
      if (!job.cancelled) row.error = describe(error);
      return;
    }
    const { key, detail } = row.cell;
    const previous = live.get(key);
    live.set(key, { detail, charge: row.charge, owners });
    loaded++;
    resident += row.charge;
    if (previous) release(previous);
  }

  function complete(job, ok, value) {
    busy = true;
    try {
      finish(job, ok, value);
      pump();
    } finally {
      busy = false;
    }
  }

  function pump() {
    while (jobs.size < concurrency && cursor < queue.length) {
      const row = queue[cursor];
      if (row.charge > budget - resident - reserved) break;
      cursor++;
      const job = { row, cancelled: false, registered: false };
      row.job = job;
      jobs.add(job);
      reserved += row.charge;
      peak = Math.max(peak, reserved + resident);
      try {
        const value = load(row.cell, {
          get cancelled() { return job.cancelled; },
          onCancel(abort) {
            if (typeof abort !== 'function' || job.registered)
              throw TypeError('Expected one partition abort callback');
            job.registered = true;
            if (job.cancelled) drop([{ dispose: abort }]);
            else if (jobs.has(job)) job.abort = abort;
          },
        });
        if (typeof value?.then === 'function') {
          Promise.resolve(value).then(
            (data) => complete(job, true, data),
            (error) => complete(job, false, error),
          );
        } else finish(job, true, value);
      } catch (error) {
        finish(job, false, error);
      }
    }
    if (jobs.size === 0 && notify) {
      notify();
      notify = idle = undefined;
    }
  }

  return {
    cellAt: (point) => index.cellAt(point),
    update(point, options) {
      enter();
      try {
        if (!index.update(point, options)) return false;
        focus = index.cellAt(point);
        schedule();
        return true;
      } finally {
        busy = false;
      }
    },
    retry(key) {
      enter();
      try {
        for (const row of wanted) {
          if (row.cell.key !== key || !row.error) continue;
          row.error = undefined;
          schedule();
          return true;
        }
        return false;
      } finally {
        busy = false;
      }
    },
    get budgetBytes() { return budget; },
    set budgetBytes(value) {
      enter();
      try {
        if (bytes === undefined) throw TypeError('Expected bytes per cell for a budgeted partition');
        budget = size(value);
        if (focus !== undefined) schedule();
      } finally {
        busy = false;
      }
    },
    settled() {
      if (!jobs.size) return Promise.resolve();
      return idle ??= new Promise((resolve) => { notify = resolve; });
    },
    get stats() {
      const near = [], far = [], failures = [];
      for (const [key, entry] of live) (entry.detail === 'near' ? near : far).push(key);
      for (const row of wanted)
        if (row.error) failures.push({ key: row.cell.key, error: row.error });
      return {
        near: near.sort(), far: far.sort(), updates: index.stats.updates, loaded, retired,
        running: jobs.size, queued: queue.length - cursor, deferred, cancelled,
        reservedBytes: reserved, residentBytes: resident, bytes: reserved + resident,
        budgetBytes: budget, peakBytes: peak, failures, cleanupErrors, lastCleanupError,
      };
    },
    dispose() {
      if (closed) return;
      enter();
      closed = true;
      queue = [];
      cursor = deferred = 0;
      for (const job of jobs) cancel(job);
      for (const entry of live.values()) release(entry);
      live.clear();
      index.dispose();
      load = mount = undefined;
      busy = false;
    },
  };
}
