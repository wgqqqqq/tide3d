// Web keeps three.js traversal, including camera/skin subclasses, manual
// parents and arbitrary non-behavior nodes. Only ordinary local composition
// is replaced. The parent matrix is always resolved at the time of use.
const binding = Symbol('behaviorMatrix');
let collecting;
let webWorldFrame = 0;
let updatingWorld = false;

export function updateWebWorld(scene, stats) {
  const previous = collecting;
  const previousUpdating = updatingWorld;
  collecting = stats;
  updatingWorld = true;
  webWorldFrame++;
  try {
    scene.updateMatrixWorld();
  } finally {
    collecting = previous;
    updatingWorld = previousUpdating;
  }
}

export function isFreshWebPose(node) {
  const entry = node[binding];
  return (
    entry !== undefined &&
    entry.frame === webWorldFrame &&
    node.updateMatrix === updateBoundMatrix &&
    node.updateMatrixWorld === entry.ordinaryWorld &&
    node.matrixAutoUpdate &&
    node.matrixWorldAutoUpdate &&
    node.pivot == null
  );
}

export function webPoseRevision(node) {
  return node[binding]?.batch.owner.revision ?? -1;
}

function baseObjectPrototype(node) {
  for (let p = Object.getPrototypeOf(node); p; p = Object.getPrototypeOf(p)) {
    if (Object.hasOwn(p, 'updateMatrix')) {
      return Object.hasOwn(p, 'traverseVisible') && Object.hasOwn(p, 'updateMatrixWorld')
        ? p
        : null;
    }
  }
  return null;
}

// Do not replace an author's local transform hook or an instrumented native
// object. Resolve the Object3D base through the object's own prototype chain
// so a second copy of Three.js does not share constructors with this SDK.
export function ordinaryWebPose(node) {
  if (Object.hasOwn(node, 'updateMatrix') || !node.matrix?.isMatrix4 ||
      Object.hasOwn(node.matrix, 'compose') || Object.hasOwn(node.matrix, 'fromArray') ||
      !Array.isArray(node.matrix.elements)) return false;
  return baseObjectPrototype(node) !== null;
}

function copyMatrix16(target, source, offset) {
  target[0] = source[offset];
  target[1] = source[offset + 1];
  target[2] = source[offset + 2];
  target[3] = source[offset + 3];
  target[4] = source[offset + 4];
  target[5] = source[offset + 5];
  target[6] = source[offset + 6];
  target[7] = source[offset + 7];
  target[8] = source[offset + 8];
  target[9] = source[offset + 9];
  target[10] = source[offset + 10];
  target[11] = source[offset + 11];
  target[12] = source[offset + 12];
  target[13] = source[offset + 13];
  target[14] = source[offset + 14];
  target[15] = source[offset + 15];
}

function updateBoundMatrix() {
  const entry = this[binding];
  if (!entry || this.pivot != null || !this.matrix?.isMatrix4) {
    return (entry?.ordinary ?? Object.getPrototypeOf(this).updateMatrix).call(this);
  }
  const { batch, offset } = entry;
  // Re-sync only when the graph advanced or memory.grow detached the view
  // (a detached TypedArray immediately reports byteLength === 0 without
  // invoking the WebAssembly.Memory.prototype.buffer C++ getter per node).
  if (batch.revision !== batch.owner.revision || batch.view.byteLength === 0) {
    batch.sync();
  }
  const source = batch.view;
  // A public Matrix4 or its elements array may have been replaced or edited
  // since the previous call. Restore its values without replacing either.
  const target = this.matrix.elements;
  if (collecting) {
    let changed = false;
    for (let i = 0; i < 16; i++) {
      if (Object.is(source[offset + i], target[i])) continue;
      copyMatrix16(target, source, offset);
      changed = true;
      break;
    }
    collecting.poseResolved++;
    if (changed) collecting.poseChanged++;
  } else {
    copyMatrix16(target, source, offset);
  }
  this.matrixWorldNeedsUpdate = true;
  if (updatingWorld) entry.frame = webWorldFrame;
}

const emptyView = new Float64Array(0);

export class WebPoseMatrices {
  revision = -1;
  view = emptyView;
  #memory = null;
  #ptr = 0;
  #length = 0;

  constructor(owner, count) {
    this.owner = owner;
    this.#length = count * 16;
    const memory = owner.graph.poseMemory?.();
    if (memory?.buffer && typeof owner.graph.poseMatricesPtr === 'function') {
      this.#memory = memory;
    } else {
      this.data = new Float64Array(this.#length);
    }
  }

  sync() {
    if (this.#memory) {
      if (this.revision !== this.owner.revision) {
        this.#ptr = this.owner.graph.poseMatricesPtr();
        this.revision = this.owner.revision;
      }
      const buffer = this.#memory.buffer;
      if (this.view.buffer !== buffer || this.view.byteOffset !== this.#ptr) {
        this.view = new Float64Array(buffer, this.#ptr, this.#length);
      }
      return;
    }
    if (this.revision !== this.owner.revision) {
      this.owner.graph.writePoseMatrices(this.data);
      this.revision = this.owner.revision;
      if (collecting) collecting.poseMatrixBytes += this.data.byteLength;
    }
    this.view = this.data;
  }

  attach(node, index) {
    const base = baseObjectPrototype(node);
    Object.defineProperty(node, binding, {
      configurable: true,
      value: {
        batch: this,
        offset: index * 16,
        ordinary: node.updateMatrix,
        ordinaryWorld: base?.updateMatrixWorld,
        frame: 0,
      },
    });
    Object.defineProperty(node, 'updateMatrix', {
      writable: true, configurable: true, value: updateBoundMatrix,
    });
  }

  detach(node) {
    if (node.updateMatrix === updateBoundMatrix) delete node.updateMatrix;
    delete node[binding];
  }

  dispose() {
    this.view = emptyView;
    this.#memory = this.data = this.owner = null;
  }
}
