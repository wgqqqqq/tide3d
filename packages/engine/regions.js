import { Resource, disposeAll, syncAsset } from './resource.js';

// A region owns one scene slot. Prioritize active cells over speculative work.
// Old decodes may settle, but a cleared slot cannot spawn the old scene.
export function regions(
  createSlot,
  { radius, retain = radius, preload = retain, concurrency = 2 },
  valid,
) {
  if (
    ![radius, retain, preload].every(Number.isFinite) ||
    radius < 0 ||
    retain < radius ||
    preload < retain ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1
  )
    throw RangeError('Invalid region radii or concurrency');
  let running = 0,
    closed = false,
    queue = [];
  const cells = new Map();
  function pump() {
    while (!closed && running < concurrency && queue.length) {
      const cell = queue.shift();
      const mode = cell.want;
      running++;
      cell.job = mode;
      const task = mode === 'active' ? cell.slot.show(cell.ref) : cell.ref.preload();
      task
        .then(
          (instance) => {
            if (closed || cell.want === 'outside') return;
            if (mode === 'warm' || instance) cell.warmed = true;
          },
          (error) => {
            if (!closed && cell.want !== 'outside') cell.error = String(error);
          },
        )
        .finally(() => {
          running--;
          cell.job = undefined;
          if (!closed) schedule();
        });
    }
  }
  function schedule() {
    queue = [...cells.values()].filter(
      (c) =>
        !c.job &&
        !c.error &&
        !c.slot.current &&
        (c.want === 'active' || (c.want === 'warm' && !c.warmed)),
    );
    queue.sort(
      (a, b) =>
        Number(b.want === 'active') - Number(a.want === 'active') || a.distance - b.distance,
    );
    pump();
  }
  const api = {
    add(ref, center) {
      if (
        closed ||
        !valid(ref) ||
        cells.has(ref.key) ||
        !Array.isArray(center) ||
        center.length !== 2 ||
        !center.every(Number.isFinite)
      )
        throw TypeError('Expected a unique local scene and an XZ center');
      cells.set(ref.key, { ref, center: [...center], slot: createSlot(), want: 'outside' });
      return api;
    },
    update(source) {
      if (closed) throw Error('Region stream closed');
      const [x, z] = source?.isVector3 ? [source.x, source.z] : source;
      if (!Number.isFinite(x) || !Number.isFinite(z))
        throw TypeError('Expected an XZ streaming source');
      const retire = [];
      for (const c of cells.values()) {
        const d = (c.distance = Math.hypot(c.center[0] - x, c.center[1] - z));
        const active = d <= radius || (c.slot.current && d <= retain);
        c.want = active ? 'active' : d <= preload ? 'warm' : 'outside';
        if (!active && (c.slot.current || c.job === 'active'))
          retire.push({ dispose: c.slot.clear });
        if (c.want === 'outside') {
          c.warmed = false;
          c.error = undefined;
        }
      }
      try {
        disposeAll(retire, 'Region retirement failed');
      } finally {
        schedule();
      }
    },
    retry(key) {
      const cell = cells.get(key);
      if (!cell || !cell.error) return false;
      cell.error = undefined;
      schedule();
      return true;
    },
    get(key) {
      return cells.get(key)?.slot.current;
    },
    get stats() {
      const active = [],
        failures = [];
      for (const [key, c] of cells) {
        if (c.slot.current) active.push(key);
        if (c.error) failures.push({ key, error: c.error });
      }
      return { active, running, queued: queue.length, failures };
    },
    dispose() {
      if (closed) return;
      closed = true;
      queue = [];
      const slots = Array.from(cells.values(), (c) => c.slot);
      cells.clear();
      disposeAll(slots, 'Region disposal failed');
    },
  };
  return api;
}

// Synchronous generated content. Asset-backed regions retain their own async
// leases and preload queue. World coordinates, never visit order, choose a seed.
export function streamCells(size, radius, create, release, seed = 0) {
  if (
    !(Number.isFinite(size) && size > 0) ||
    !Number.isSafeInteger(radius) ||
    radius < 0 ||
    !Number.isSafeInteger(seed) ||
    typeof create !== 'function' ||
    typeof release !== 'function'
  )
    throw new TypeError(
      'Expected positive size, nonnegative integer radius, two callbacks and an integer seed',
    );
  let live = new Map(),
    closed = false,
    busy = false,
    lastX,
    lastZ;
  const stats = { live: 0, loaded: 0, retired: 0 };
  const retire = (cell) => {
    stats.retired++;
    return release(cell);
  };
  return {
    get stats() {
      return { ...stats };
    },
    update(x, z) {
      if (closed || busy) throw Error('Generated cell stream closed or busy');
      const cx = Math.floor(x / size),
        cz = Math.floor(z / size);
      if (
        ![cx, cz].every(
          (v) => Number.isSafeInteger(v) && Number.isSafeInteger(Math.abs(v) + radius + 1),
        )
      )
        throw RangeError('Invalid cell coordinates');
      if (cx === lastX && cz === lastZ) return;
      busy = true;
      try {
        const next = new Map(),
          created = [];
        try {
          for (let j = cz - radius; j <= cz + radius; j++)
            for (let i = cx - radius; i <= cx + radius; i++) {
              const key = i + ',' + j;
              if (live.has(key)) {
                next.set(key, live.get(key));
                continue;
              }
              let k = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x85ebca77) ^ seed;
              k = Math.imul(k ^ (k >>> 16), 0x7feb352d);
              const cell = new Resource(syncAsset(create(i, j, (k ^ (k >>> 15)) >>> 0)), retire);
              created.push(cell);
              next.set(key, cell);
              stats.loaded++;
            }
        } catch (e) {
          disposeAll(created, 'Cell creation and rollback failed', e);
        }
        const old = live;
        live = next;
        lastX = cx;
        lastZ = cz;
        stats.live = live.size;
        for (const key of next.keys()) old.delete(key);
        disposeAll(old.values(), 'Generated cell disposal failed');
      } finally {
        busy = false;
      }
    },
    dispose() {
      if (closed) return;
      if (busy) throw Error('Generated cell stream busy');
      closed = true;
      stats.live = 0;
      try {
        disposeAll(live.values(), 'Generated cell disposal failed');
      } finally {
        live.clear();
      }
    },
  };
}
