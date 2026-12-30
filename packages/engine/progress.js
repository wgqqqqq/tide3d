// The optional game-wide progress source is independent of level components.
// JSON.stringify normally drops callbacks and turns non-finite numbers into
// null. Reject lossy values before passing anything to the optional host.
function jsonValue(key, value) {
  if (
    value === this[key] &&
    (value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      Number.isFinite(value) ||
      Array.isArray(value) ||
      (typeof value === 'object' &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))))
  )
    return value;
  throw new TypeError('Save data must contain only JSON values');
}

// Also used between levels when no storage adapter is installed.
export function copyState(value) {
  return JSON.parse(JSON.stringify(value, jsonValue));
}

function readLevels(levels = {}) {
  const record = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (!record(levels)) throw TypeError('Expected a level checkpoint object');
  const rows = new Map(Object.entries(levels));
  for (const [name, components] of rows) {
    if (!name.trim() || !record(components))
      throw TypeError('Invalid checkpoint for level "' + name + '"');
    for (const id of Object.keys(components))
      if (!id || id !== id.trim())
        throw TypeError('Invalid checkpoint key in level "' + name + '"');
  }
  return rows;
}

function synchronous(value) {
  if (typeof value?.then === 'function') {
    Promise.resolve(value).catch(() => {});
    throw TypeError('Expected synchronous progress and storage');
  }
  return value;
}

export class Progress {
  #busy = false;
  #run(action) {
    if (this.#busy) throw Error('Nested checkpoint operation');
    this.#busy = true;
    try {
      return action();
    } finally {
      this.#busy = false;
    }
  }
  #progress;
  get progress() {
    return this.#progress;
  }
  #storage;
  #key;
  #levels = new Map();
  #source;

  constructor({ storage, progress, saveKey = 'tide3d.save.v2' } = {}) {
    if (
      storage != null &&
      (typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function')
    )
      throw new TypeError('Expected storage with getItem and setItem');
    if (typeof saveKey !== 'string' || !saveKey.trim())
      throw new TypeError('Expected a non-empty saveKey');
    if (
      progress !== undefined &&
      !['initial', 'snapshot', 'restore'].every(
        (method) => typeof progress?.[method] === 'function',
      )
    )
      throw TypeError('Expected a synchronous progress source with initial, snapshot and restore');
    this.#progress = progress;
    this.#storage = storage;
    this.#key = saveKey;
  }

  // Stage the outgoing level before its cleanups run. Only a successful
  // transition commits this map. The current source remains live on failure.
  captureLevels() {
    return this.#run(() => this.#captureLevels());
  }

  #captureLevels() {
    const source = this.#source;
    if (!source) return this.#levels;
    const components = source.capture();
    if (!components && !this.#levels.has(source.name)) return this.#levels;
    const rows = new Map(this.#levels);
    if (components) rows.set(source.name, components);
    else rows.delete(source.name);
    return rows;
  }

  commitLevels(rows, source) {
    this.#levels = rows;
    this.#source = source;
  }

  #store(text) {
    synchronous(this.#storage?.setItem(this.#key, text));
  }

  // The live source, wire data and staged level checkpoints never share
  // mutable state. Keep the last valid snapshot until all participants accept.
  #replace(saved, rows, text) {
    const source = this.#progress;
    const previous = source && copyState(synchronous(source.snapshot()));
    try {
      if (source) synchronous(source.restore(saved.progress));
      if (text !== undefined) this.#store(text);
    } catch (error) {
      if (source) {
        try {
          synchronous(source.restore(previous));
        } catch (rollback) {
          throw new AggregateError(
            [error, rollback],
            'Checkpoint restore and rollback both failed: ' + error,
          );
        }
      }
      throw error;
    }
    this.commitLevels(rows);
    return saved.data;
  }

  save(data = null) {
    return this.#run(() => {
      const state = { version: 2, data };
      if (this.#progress) state.progress = synchronous(this.#progress.snapshot());
      const rows = this.#captureLevels();
      if (rows.size) state.levels = Object.fromEntries(rows);
      const text = JSON.stringify(state, jsonValue);
      this.#store(text);
      return JSON.parse(text);
    });
  }

  restart(initial) {
    return this.#run(() => {
      const state = { version: 2, data: initial };
      if (this.#progress) state.progress = synchronous(this.#progress.initial());
      const text = JSON.stringify(state, jsonValue);
      return this.#replace(JSON.parse(text), new Map(), text);
    });
  }

  loadOr(initial) {
    return this.#run(() => {
      const fallback = copyState(initial);
      return this.#load() ?? fallback;
    });
  }

  load(snapshot) {
    return this.#run(() => this.#load(snapshot));
  }

  #load(snapshot) {
    const text =
      snapshot === undefined
        ? synchronous(this.#storage?.getItem(this.#key))
        : JSON.stringify(snapshot, jsonValue);
    if (text == null) return undefined;
    if (typeof text !== 'string') throw new TypeError('Expected synchronous JSON storage');
    const saved = JSON.parse(text, jsonValue);
    if (
      saved?.version !== 2 ||
      !Object.hasOwn(saved, 'data') ||
      Object.keys(saved).some((key) => !['version', 'data', 'levels', 'progress'].includes(key)) ||
      Object.hasOwn(saved, 'progress') !== !!this.#progress
    )
      throw new TypeError('Expected a v2 save matching the configured progress source');
    const rows = readLevels(saved.levels);
    // Loading selects a checkpoint for the next build. A still-visible old
    // level must not overwrite it, even if save() precedes go().
    return this.#replace(saved, rows);
  }
}
