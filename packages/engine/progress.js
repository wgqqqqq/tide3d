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

export class Progress {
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

  #write(state) {
    const text = JSON.stringify(state, jsonValue);
    const saved = JSON.parse(text);
    this.#storage?.setItem(this.#key, text);
    return saved;
  }

  save(data = null) {
    const state = { version: 2, data };
    if (this.#progress) state.progress = this.#progress.snapshot();
    const rows = this.captureLevels();
    if (rows.size) state.levels = Object.fromEntries(rows);
    return this.#write(state);
  }

  restart(initial) {
    const state = { version: 2, data: initial };
    if (this.#progress) state.progress = this.#progress.initial();
    // Never touch the live model if validation or writing to disk fails.
    const saved = this.#write(state);
    this.#progress?.restore(saved.progress);
    this.commitLevels(new Map());
    return saved.data;
  }

  loadOr(initial) {
    const fallback = copyState(initial);
    return this.load() ?? fallback;
  }

  load(snapshot) {
    const text =
      snapshot === undefined
        ? this.#storage?.getItem(this.#key)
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
    this.#progress?.restore(saved.progress);
    // Loading selects a checkpoint for the next build. A still-visible old
    // level must not overwrite it, even if save() precedes go().
    this.commitLevels(rows);
    return saved.data;
  }
}
