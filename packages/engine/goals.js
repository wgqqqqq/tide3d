export class Goals {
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

  initial() {
    return Object.fromEntries(Array.from(this.#goals.keys(), (id) => [id, 0]));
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
