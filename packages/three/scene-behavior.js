import { DirectPoses, recordPose } from './scene-behavior-poses.js';
import { recordScalars } from './scalar-program.js';

// Shared with @tide3d/engine position writers. A realm-local weak map lets
// both SDKs reserve fields without importing each other.
const claims = Symbol.for('tide3d.numericBindings.v1');

function writable(target, key) {
  if (!target || typeof target !== 'object' || typeof key !== 'string') return false;
  for (let owner = target; owner; owner = Object.getPrototypeOf(owner)) {
    const d = Object.getOwnPropertyDescriptor(owner, key);
    if (d) return d.set || (d.writable && (owner === target || Object.isExtensible(target)));
  }
  return false;
}

function unclaim(reservations, start = 0) {
  const owners = globalThis[claims];
  while (reservations.length > start) {
    const { target, key } = reservations.pop();
    const fields = owners.get(target);
    fields.delete(key);
    if (!fields.size) owners.delete(target);
  }
}

function compile(build, bindings, reservations) {
  const { code, columns, time, input, operand } = recordScalars('SceneBehavior', 1_000_000);
  const outputs = [], poses = [];
  let recording = true;
  function claim(target, key) {
    const owners = globalThis[claims] ??= new WeakMap();
    let fields = owners.get(target);
    if (!fields) owners.set(target, (fields = new Set()));
    if (fields.has(key)) throw Error('SceneBehavior already bound to ' + key);
    fields.add(key);
    reservations.push({ target, key });
  }
  function output(target, key, expression, single = false) {
    if (!writable(target, key) || !Number.isFinite(target[key]))
      throw TypeError('Expected a writable numeric SceneBehavior property');
    const slot = operand(expression);
    if (single) claim(target, key);
    bindings.push({ target, key });
    return outputs.push(slot) - 1;
  }
  function bind(target, key, expression) {
    if (!recording) throw Error('SceneBehavior.bind is only available during construction');
    output(target, key, expression, true);
  }
  function transform(node, channels) {
    if (!recording) throw Error('SceneBehavior.transform is only available during construction');
    // A builder may catch a conflict and choose another object.
    const first = outputs.length, start = reservations.length;
    try {
      poses.push(recordPose(node, channels, claim, output));
    } catch (error) {
      unclaim(reservations, start);
      outputs.length = bindings.length = first;
      throw error;
    }
  }
  try {
    if (build({ time, input, bind, transform })?.then)
      throw TypeError('SceneBehavior requires a synchronous callback');
  } finally {
    recording = false;
  }
  if (!outputs.length) throw TypeError('SceneBehavior requires at least one binding');
  const program = new Float64Array(2 + code.length);
  program[0] = 1;
  program[1] = columns.size;
  program.set(code, 2);
  return { program, outputs: Uint32Array.from(outputs), names: [...columns.keys()], poses };
}

export class SceneBehavior {
  #bindings = [];
  #reservations = [];
  #poses;
  #directChanges = 0;
  #graph;
  #names;
  #inputs;
  #evaluated = 0;
  #updating = false;

  constructor(build) {
    try {
      const { program, outputs, names, poses } = compile(build, this.#bindings, this.#reservations);
      this.#names = names;
      this.#inputs = new Float64Array(names.length);
      const host = globalThis.__tideHost?.createSimulation?.();
      try {
        if (!host?.createBehaviorGraph)
          throw Error('TIDE_MISSING_SCENE_BEHAVIOR: rebuild the Tide3D host');
        this.#graph = host.createBehaviorGraph(program, outputs);
        if (poses.length) this.#poses = new DirectPoses(this.#graph, poses);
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

  get directPoses() {
    return this.#poses?.active.length ?? 0;
  }

  get poseReads() {
    return this.#poses?.reads ?? 0;
  }

  get directChanges() {
    return this.#directChanges;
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
        const direct = this.directPoses > 0;
        const header = direct ? 4 : 3;
        const retained = direct ? changes[3] : 0;
        if (changes[0] !== (direct ? 2 : 1) || changes.length !== header + 2 * (changes[2] - retained))
          throw Error('Invalid SceneBehavior packet');
        if (retained) this.#poses.revision++;
        this.#directChanges = retained;
        for (let i = header; i < changes.length; i += 2) {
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
    this.#poses?.release();
    unclaim(this.#reservations);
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
