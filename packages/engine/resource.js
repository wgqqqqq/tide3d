// One owner per object identity. A borrowed value never registers a disposer.
// The owner may retire immediately, but the last live lease decides when to free it.
const owners = new WeakSet();

// Creation of prefabs and generated cells is synchronous. Async loaders
// belong in AssetStream, where late values have an owner and a release path.
export function syncAsset(value) {
  if (typeof value?.then !== 'function') return value;
  Promise.resolve(value).catch(() => {});
  throw TypeError('Expected a synchronous asset factory');
}

// Teardown is synchronous. If a callback violates this contract, report it
// immediately and keep its objects claimed until its promise actually settles.
function disposeSync(action, unlock) {
  let pending = false;
  try {
    const result = action();
    if (typeof result?.then !== 'function') return;
    const done = () => unlock?.();
    Promise.resolve(result).then(done, done);
    pending = true;
    throw TypeError('Expected synchronous resource disposal');
  } finally {
    if (!pending) unlock?.();
  }
}

export function disposeAll(items, label, ...errors) {
  const previous = errors.length;
  for (const item of items) {
    try {
      disposeSync(() => item.dispose());
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > previous) throw new AggregateError(errors, label);
  if (previous) throw errors[0];
}

export class Resource {
  #value;
  #release;
  #claims;
  #active = 0;
  #retired = false;
  #released = false;

  constructor(value, release, owned = []) {
    if (release) {
      // Snapshot before claiming anything so a conflict never leaves a partially
      // registered graph, even if the caller mutates its original collection.
      this.#claims = [value, ...owned].filter(
        (item) => item && (typeof item === 'object' || typeof item === 'function'),
      );
      if (this.#claims.some((item) => owners.has(item)))
        throw Error('Resource already has an owner');
      for (const item of this.#claims) owners.add(item);
    }
    this.#value = value;
    this.#release = release;
  }
  get active() {
    return this.#active;
  }
  get retired() {
    return this.#retired;
  }
  get released() {
    return this.#released;
  }

  acquire(idle) {
    if (this.#retired) throw Error('Resource retired');
    this.#active++;
    let owner = this;
    return Object.freeze({
      get value() {
        if (!owner) throw Error('Asset lease released');
        return owner.#value;
      },
      dispose() {
        if (!owner) return;
        const current = owner;
        const callback = idle;
        owner = idle = undefined;
        if (--current.#active) return;
        if (current.#retired) current.#finish();
        else callback?.();
      },
    });
  }

  dispose() {
    if (this.#retired) return;
    this.#retired = true;
    if (!this.#active) this.#finish();
  }

  #finish() {
    const value = this.#value;
    const release = this.#release;
    const claims = this.#claims;
    this.#released = true;
    this.#value = this.#release = this.#claims = undefined;
    if (!release) return;
    disposeSync(
      () => release(value),
      () => {
        for (const item of claims) owners.delete(item);
      },
    );
  }
}
