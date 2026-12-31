// Web keeps three.js traversal, including camera/skin subclasses, manual
// parents and arbitrary non-behavior nodes. Only ordinary local composition
// is replaced. The parent matrix is always resolved at the time of use.
const binding = Symbol('behaviorMatrix');
let collecting;

export function updateWebWorld(scene, stats) {
  const previous = collecting;
  collecting = stats;
  try {
    scene.updateMatrixWorld();
  } finally {
    collecting = previous;
  }
}

// Do not replace an author's local transform hook or an instrumented native
// object. Resolve the Object3D base through the object's own prototype chain
// so a second copy of Three.js does not share constructors with this SDK.
export function ordinaryWebPose(node) {
  if (Object.hasOwn(node, 'updateMatrix') || !node.matrix?.isMatrix4 ||
      Object.hasOwn(node.matrix, 'compose') || Object.hasOwn(node.matrix, 'fromArray') ||
      !Array.isArray(node.matrix.elements)) return false;
  for (let p = Object.getPrototypeOf(node); p; p = Object.getPrototypeOf(p)) {
    if (Object.hasOwn(p, 'updateMatrix')) {
      return Object.hasOwn(p, 'traverseVisible') && Object.hasOwn(p, 'updateMatrixWorld');
    }
  }
  return false;
}

function updateBoundMatrix() {
  const entry = this[binding];
  if (!entry || this.pivot != null || !this.matrix?.isMatrix4) {
    return (entry?.ordinary ?? Object.getPrototypeOf(this).updateMatrix).call(this);
  }
  const { batch, offset } = entry;
  if (batch.revision !== batch.owner.revision) {
    batch.owner.graph.writePoseMatrices(batch.data);
    batch.revision = batch.owner.revision;
    if (collecting) collecting.poseMatrixBytes += batch.data.byteLength;
  }
  // A public Matrix4 or its elements array may have been replaced or edited
  // since the previous call. Restore its values without replacing either.
  const target = this.matrix.elements, source = batch.data;
  let changed = false;
  for (let i = 0; i < 16; i++) {
    const value = source[offset + i];
    if (Object.is(value, target[i])) continue;
    // The first difference establishes dirtiness. A contiguous copy of
    // the row is cheaper for animated rotations than 16 boxed comparisons.
    this.matrix.fromArray(source, offset);
    changed = true;
    break;
  }
  this.matrixWorldNeedsUpdate = true;
  if (collecting) {
    collecting.poseResolved++;
    if (changed) collecting.poseChanged++;
  }
}

export class WebPoseMatrices {
  revision = -1;

  constructor(owner, count) {
    this.owner = owner;
    this.data = new Float64Array(count * 16);
  }

  attach(node, index) {
    Object.defineProperty(node, binding, {
      configurable: true, value: { batch: this, offset: index * 16, ordinary: node.updateMatrix },
    });
    Object.defineProperty(node, 'updateMatrix', {
      writable: true, configurable: true, value: updateBoundMatrix,
    });
  }

  detach(node) {
    if (node.updateMatrix === updateBoundMatrix) delete node.updateMatrix;
    delete node[binding];
  }
}
