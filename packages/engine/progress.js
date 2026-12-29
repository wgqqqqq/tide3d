// A checkpoint keeps counters, explicit game data and optional level component state.
class Quests {
  #goals = new Map();

  add(id, { target = 1 } = {}) {
    if (typeof id !== 'string' || !id.trim() || this.#goals.has(id))
      throw new TypeError('Expected a unique non-empty quest id');
    if (!Number.isSafeInteger(target) || target < 1)
      throw new RangeError('Expected a positive integer target');
    this.#goals.set(id, { target, value: 0 });
    return this;
  }

  #goal(id) {
    const goal = this.#goals.get(id);
    if (!goal) throw new RangeError('Unknown quest ' + id);
    return goal;
  }

  advance(id, amount = 1) {
    const goal = this.#goal(id);
    if (!Number.isSafeInteger(amount) || amount < 0)
      throw new RangeError('Expected a non-negative integer amount');
    goal.value = Math.min(goal.target, goal.value + amount);
    return goal.value;
  }

  get(id) {
    return this.#goal(id).value;
  }

  complete(id) {
    const goal = this.#goal(id);
    return goal.value === goal.target;
  }

  snapshot() {
    return Object.fromEntries(Array.from(this.#goals, ([id, goal]) => [id, goal.value]));
  }

  restore(values) {
    if (
      !values ||
      typeof values !== 'object' ||
      Array.isArray(values) ||
      Object.keys(values).length !== this.#goals.size
    )
      throw new TypeError('Save does not match the registered quests');
    // Validate the whole checkpoint before changing a single live counter.
    for (const [id, goal] of this.#goals) {
      const n = values[id];
      if (!Object.hasOwn(values, id) || !Number.isSafeInteger(n) || n < 0 || n > goal.target)
        throw new RangeError('Invalid saved progress for quest ' + id);
    }
    for (const [id, goal] of this.#goals) goal.value = values[id];
  }
}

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
  quests = new Quests();
  #storage;
  #key;
  #levels = new Map();
  #source;

  constructor({ storage, saveKey = 'tide3d.save' } = {}) {
    if (
      storage != null &&
      (typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function')
    )
      throw new TypeError('Expected storage with getItem and setItem');
    if (typeof saveKey !== 'string' || !saveKey.trim())
      throw new TypeError('Expected a non-empty saveKey');
    this.#storage = storage;
    this.#key = saveKey;
  }

  // Stage the outgoing level before its cleanups run. Only a successful
  // transition commits this map. The current source remains live on failure.
  captureLevels() {
    const components = this.#source?.capture();
    if (!components) return this.#levels;
    return new Map(this.#levels).set(this.#source.name, components);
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
    const state = { version: 1, quests: this.quests.snapshot(), data };
    const rows = this.captureLevels();
    if (rows.size) state.levels = Object.fromEntries(rows);
    return this.#write(state);
  }

  restart(initial) {
    const quests = this.quests.snapshot();
    for (const id of Object.keys(quests)) quests[id] = 0;
    // Skip the old level's writers. Commit only after validation and storage succeed.
    const saved = this.#write({ version: 1, quests, data: initial });
    this.quests.restore(saved.quests);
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
    if (saved?.version !== 1 || !Object.hasOwn(saved, 'data'))
      throw new TypeError('Expected a v1 save with explicit game data');
    const rows = readLevels(saved.levels);
    this.quests.restore(saved.quests);
    // Loading selects a checkpoint for the next build. A still-visible old
    // level must not overwrite it, even if save() precedes go().
    this.commitLevels(rows);
    return saved.data;
  }
}
