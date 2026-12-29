// A region owns one scene slot. Prioritize active cells over speculative work.
// Old decodes may settle, but a cleared slot cannot spawn the old scene.
export function regions(
  bank,
  level,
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
      cells.set(ref.key, { ref, center: [...center], slot: bank.slot(level), want: 'outside' });
      return api;
    },
    update(source) {
      if (closed) throw Error('Region stream closed');
      const [x, z] = source?.isVector3 ? [source.x, source.z] : source;
      if (!Number.isFinite(x) || !Number.isFinite(z))
        throw TypeError('Expected an XZ streaming source');
      for (const c of cells.values()) {
        const d = (c.distance = Math.hypot(c.center[0] - x, c.center[1] - z));
        const active = d <= radius || (c.slot.current && d <= retain);
        c.want = active ? 'active' : d <= preload ? 'warm' : 'outside';
        if (!active && (c.slot.current || c.job === 'active')) c.slot.clear();
        if (c.want === 'outside') {
          c.warmed = false;
          c.error = undefined;
        }
      }
      schedule();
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
      for (const c of cells.values()) c.slot.dispose();
      cells.clear();
    },
  };
  return api;
}
