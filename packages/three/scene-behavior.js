import { recordScalars } from './scalar-program.js';

// Reserve only the fields being driven. Keep the original data properties and
// accessors (including Euler's quaternion synchronization) intact.
// Shared with @tide3d/engine position writers. A realm-local weak map lets
// both SDKs reserve fields without patching vectors or importing each other.
const claims = Symbol.for('tide3d.numericBindings.v1');

function writable(target, key) {
  if (!target || typeof target !== 'object' || typeof key !== 'string') return false;
  for (let owner = target; owner; owner = Object.getPrototypeOf(owner)) {
    const d = Object.getOwnPropertyDescriptor(owner, key);
    if (d) return d.set || (d.writable && (owner === target || Object.isExtensible(target)));
  }
  return false;
}

function compile(build, bindings) {
  const { code, columns, time, input, operand } = recordScalars('SceneBehavior', 1_000_000);
  const outputs = [];
  let recording = true;
  function bind(target, key, expression) {
    if (!recording) throw Error('SceneBehavior.bind is only available during construction');
    if (!writable(target, key) || !Number.isFinite(target[key]))
      throw TypeError('Expected a writable numeric SceneBehavior property');
    const slot = operand(expression);
    const owners = globalThis[claims] ??= new WeakMap();
    let fields = owners.get(target);
    if (!fields) owners.set(target, (fields = new Set()));
    if (fields.has(key)) throw Error('SceneBehavior already bound to ' + key);
    fields.add(key);
    bindings.push({ target, key });
    outputs.push(slot);
  }
  try {
    if (build({ time, input, bind })?.then)
      throw TypeError('SceneBehavior requires a synchronous callback');
  } finally {
    recording = false;
  }
  if (!outputs.length) throw TypeError('SceneBehavior requires at least one binding');
  const program = new Float64Array(2 + code.length);
  program[0] = 1;
  program[1] = columns.size;
  program.set(code, 2);
  return { program, outputs: Uint32Array.from(outputs), names: [...columns.keys()] };
}

export class SceneBehavior {
  #bindings = [];
  #graph;
  #names;
  #inputs;
  #evaluated = 0;
  #updating = false;

  constructor(build) {
    try {
      const { program, outputs, names } = compile(build, this.#bindings);
      this.#names = names;
      this.#inputs = new Float64Array(names.length);
      const host = globalThis.__tideHost?.createSimulation?.();
      try {
        if (!host?.createBehaviorGraph)
          throw Error('TIDE_MISSING_SCENE_BEHAVIOR: rebuild the Tide3D host');
        this.#graph = host.createBehaviorGraph(program, outputs);
      } finally {
        host?.free?.();
      }
    } catch (error) {
      this.#release();
      throw error;
    }
  }

  get backend() {
    return 'rust';
  }

  get evaluatedNodes() {
    return this.#evaluated;
  }

  update(time, inputs) {
    if (!this.#graph) throw Error('SceneBehavior disposed');
    if (this.#updating) throw Error('SceneBehavior update in progress');
    if (!Number.isFinite(time)) throw TypeError('Expected finite SceneBehavior time');
    this.#updating = true;
    try {
      for (let i = 0; i < this.#names.length; i++) {
        const name = this.#names[i], value = inputs?.[name];
        if (!Number.isFinite(value)) throw TypeError('Expected finite input ' + name);
        this.#inputs[i] = value;
      }
      // Rust validates all results before advancing its cache. A rejected
      // evaluation leaves the last successful publication available for retry.
      const changes = this.#graph.update(time, this.#inputs);
      try {
        if (changes[0] !== 1 || changes.length !== 3 + 2 * changes[2])
          throw Error('Invalid SceneBehavior packet');
        for (let i = 3; i < changes.length; i += 2) {
          const { target, key } = this.#bindings[changes[i]];
          target[key] = changes[i + 1];
        }
        this.#evaluated = changes[1];
        return changes[2];
      } catch (error) {
        // A throwing setter can leave public objects partially updated. Never
        // reuse the Rust cache after losing a published change.
        this.#release();
        throw error;
      }
    } finally {
      this.#updating = false;
    }
  }

  #release() {
    const owners = globalThis[claims];
    for (const { target, key } of this.#bindings) {
      const fields = owners.get(target);
      fields.delete(key);
      if (!fields.size) owners.delete(target);
    }
    this.#bindings.length = 0;
    this.#names = this.#inputs = undefined;
    const graph = this.#graph;
    this.#graph = undefined;
    graph?.free();
  }

  dispose() {
    if (this.#updating) throw Error('SceneBehavior update in progress');
    this.#release();
  }
}
