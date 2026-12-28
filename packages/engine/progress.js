// A checkpoint keeps counters and explicit JSON data. Game code owns the
// objectives and decides how to restore the world from the returned data.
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

export class Progress {
  quests = new Quests();
  #storage;
  #key;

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

  save(data = null) {
    const text = JSON.stringify({ version: 1, quests: this.quests.snapshot(), data }, jsonValue);
    this.#storage?.setItem(this.#key, text);
    return JSON.parse(text);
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
    this.quests.restore(saved.quests);
    return saved.data;
  }
}
