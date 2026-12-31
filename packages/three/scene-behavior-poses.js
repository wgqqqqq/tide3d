import { ordinaryWebPose, WebPoseMatrices } from './pose-matrices.js';

// One local pose is a single writer unit. Rotation and quaternion are two
// public views of the same orientation, including on hosts using setters.
const groups = ['position', 'rotation', 'scale'];
const axes = ['x', 'y', 'z'];
const layout = Symbol.for('tide3d.objectLayout');

export function recordPose(node, channels, claim, output) {
  if (!node?.isObject3D || !channels || typeof channels !== 'object')
    throw TypeError('Expected an Object3D and transform channels');
  const indices = new Array(9).fill(-1);
  for (const [key, values] of Object.entries(channels)) {
    const group = groups.indexOf(key);
    if (group < 0 || !values || typeof values !== 'object')
      throw TypeError('Expected position, rotation or scale channels');
    for (const [axis, value] of Object.entries(values)) {
      const offset = axes.indexOf(axis);
      if (offset < 0) throw TypeError('Expected x, y or z transform axis');
      indices[group * 3 + offset] = output(node[key], axis, value);
    }
  }
  if (indices.every((i) => i < 0)) throw TypeError('Expected at least one transform axis');
  for (const key of groups) for (const axis of axes) claim(node[key], axis);
  for (const key of ['x', 'y', 'z', 'w']) {
    claim(node.quaternion, key);
    claim(node.quaternion, '_' + key);
  }
  for (const key of ['_x', '_y', '_z']) claim(node.rotation, key);
  return { node, indices };
}

// Positions, XYZ angles, scale and the original quaternion. Keep all aliases
// (including references captured before binding) on the same Three.js objects.
function fields(node) {
  const result = [];
  for (const key of [...groups, 'quaternion']) {
    const target = node[key];
    const prefix = key === 'rotation' || key === 'quaternion' ? '_' : '';
    for (const axis of key === 'quaternion' ? 'xyzw' : 'xyz') {
      const name = prefix + axis;
      const descriptor = Object.getOwnPropertyDescriptor(target, name);
      if (!descriptor?.configurable || !(descriptor.writable || descriptor.set)) return;
      if (key === 'rotation' && !descriptor.writable) return;
      result.push({ target, name, descriptor });
    }
  }
  return result;
}

function poseFields(node, web) {
  if (
    !node.matrix ||
    !node.matrixAutoUpdate ||
    !node.matrixWorldAutoUpdate ||
    node.pivot != null ||
    node.rotation.order !== 'XYZ' ||
    !Object.isExtensible(node) ||
    '__tidePose' in node
  ) return;
  if (web) {
    if (!ordinaryWebPose(node)) return;
  } else if (!Object.hasOwn(node.matrix, '__tideMatrixStorage') ||
             !node.constructor?.[layout]?.poseFields?.(node)) return;
  const order = Object.getOwnPropertyDescriptor(node.rotation, '_order');
  if (!order?.configurable || !order.writable) return;
  const descriptors = fields(node);
  // Custom setters must still run through ordinary property publication.
  if (web && descriptors?.some(({ descriptor }) => !descriptor.writable)) return;
  return descriptors;
}

function rejectWrite() {
  throw Error('TIDE_TRANSFORM_OWNER: dispose the SceneBehavior before editing this transform');
}

// A single graph epoch invalidates every cached JS snapshot in constant time.
// With no public readers the only JS pose copies are setup and hand-back.
export class DirectPoses {
  active = [];
  reads = 0;
  revision = 0;
  #memory;
  #valuesPtr = 0;
  #valuesLen = 0;
  #valuesView;

  constructor(graph, poses) {
    if (!graph.configurePoses || !graph.readPose) return;
    const web =
      typeof graph.writePoseMatrices === 'function' ||
      typeof graph.poseMatricesPtr === 'function';
    const selected = [];
    for (const { node, indices } of poses) {
      const fields = poseFields(node, web);
      if (!fields) continue;
      const value = fields.map(({ target, name }) => target[name]);
      if (value.every(Number.isFinite))
        selected.push({ node, indices, fields, value, revision: 0, index: selected.length });
    }
    if (!selected.length) return;
    const rows = new Float64Array(22 * selected.length);
    selected.forEach(({ value, indices }, i) => {
      rows.set(value, 22 * i);
      rows.set(indices, 22 * i + 13);
    });
    const ids = graph.configurePoses(rows);
    if (ids.length !== selected.length || ids.some((id) => !id))
      throw Error('Invalid SceneBehavior pose handles');
    this.graph = graph;
    if (web) {
      const memory = graph.poseMemory?.();
      if (memory?.buffer && typeof graph.poseValuesPtr === 'function') {
        this.#memory = memory;
        this.#valuesPtr = graph.poseValuesPtr();
        this.#valuesLen = selected.length * 13;
      }
      this.matrices = new WebPoseMatrices(this, selected.length);
    }
    try {
      selected.forEach((pose, i) => this.attach(pose, ids[i]));
    } catch (error) {
      this.release();
      throw error;
    }
  }

  read(pose) {
    if (pose.revision !== this.revision) {
      if (this.#memory) {
        if (!this.#valuesView || this.#valuesView.byteLength === 0) {
          this.#valuesView = new Float64Array(this.#memory.buffer, this.#valuesPtr, this.#valuesLen);
        }
        const offset = pose.index * 13;
        const target = pose.value;
        for (let i = 0; i < 13; i++) target[i] = this.#valuesView[offset + i];
      } else {
        pose.value = this.graph.readPose(pose.id);
      }
      pose.revision = this.revision;
      this.reads++;
    }
    return pose.value;
  }

  attach(pose, id) {
    const { node, fields } = pose;
    node.__tideHandle?.reset();
    node.constructor?.[layout]?.poseChanged?.();
    pose.id = id;
    Object.defineProperty(node, '__tidePose', { configurable: true, value: id });
    // Order changes would reinterpret all three angles without going through
    // any of the axis setters.
    pose.order = Object.getOwnPropertyDescriptor(node.rotation, '_order');
    this.active.push(pose);
    this.matrices?.attach(node, this.active.length - 1);
    Object.defineProperty(node.rotation, '_order', {
      get: () => 'XYZ',
      set: rejectWrite,
      configurable: true,
      enumerable: pose.order.enumerable,
    });
    fields.forEach(({ target, name, descriptor }, i) => {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: () => this.read(pose)[i],
        set: rejectWrite,
      });
    });
  }

  release() {
    for (const pose of this.active) {
      const { node, fields, order } = pose;
      const value = this.read(pose);
      node.__tideHandle?.reset();
      node.constructor?.[layout]?.poseChanged?.();
      this.matrices?.detach(node);
      delete node.__tidePose;
      Object.defineProperty(node.rotation, '_order', order);
      // Restore backing values without recomposing Euler angles, which would
      // lose the exact quaternion for a pose with no animated rotation.
      fields.forEach(({ target, name, descriptor }, i) => {
        if (descriptor.set) descriptor.set.call(target, value[i]);
        else descriptor.value = value[i];
        Object.defineProperty(target, name, descriptor);
      });
    }
    this.active.length = 0;
    this.matrices?.dispose?.();
    this.matrices = this.graph = this.#memory = this.#valuesView = undefined;
  }
}
