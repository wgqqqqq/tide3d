// The renderer consumes a borrowed Rust source. Keep the original private key
// so regional bindings can still be used with immediate predecessor hosts.
export const instanceSource = Symbol.for('tide3d.network.regions');

// Rust simulations borrow a view via renderer-provided Web/native adapters.
// Other producers can own their submission and cache policy.
function submitFlow(backend, batch, slot, counters, matrix, adapters) {
  return adapters.flow(this, backend, batch, slot, counters, matrix);
}

function submitRegions(backend, batch, slot, counters, matrix, adapters) {
  return adapters.regions(this, backend, batch, slot, counters, matrix);
}

function submitNetwork(backend, batch, slot, counters, matrix, adapters) {
  return adapters.network(this, backend, batch, slot, counters, matrix);
}

function submission(world, kind) {
  if (typeof world?.submit === 'function') return world.submit.bind(world);
  if (kind === 'flow') return submitFlow;
  if (kind === 'regions') return submitRegions;
  if (kind === 'network') return submitNetwork;
  throw TypeError('Expected an instance source with a submit method');
}

function checkCount(visible, capacity) {
  if (!Number.isSafeInteger(visible) || visible < 0 || visible > capacity)
    throw RangeError('Visible instance count exceeds the bound capacity');
}

export function bindInstances(world, kind, mesh, capacity, visible) {
  if (mesh?.[instanceSource]) throw Error('InstancedMesh already bound');
  if (
    !mesh?.isInstancedMesh ||
    !Number.isSafeInteger(capacity) ||
    capacity < 0 ||
    !(mesh.instanceMatrix?.count >= capacity) ||
    mesh.instanceColor ||
    mesh.morphTexture ||
    mesh.material?.isShaderMaterial
  )
    throw TypeError(
      'Expected a full-capacity InstancedMesh without per-instance colors, morphs or custom shaders',
    );
  checkCount(visible, capacity);
  const matrix = mesh.instanceMatrix;
  const source = {
    submit: submission(world, kind),
    world,
    kind,
    capacity,
    revision: 0,
    count: visible,
    matrix,
    version: matrix.version,
    array: matrix.array,
    cull: mesh.frustumCulled,
  };
  Object.defineProperty(mesh, instanceSource, { configurable: true, value: source });
  mesh.frustumCulled = false;
  mesh.count = visible;
  return mesh;
}

export function updateInstances(mesh, visible) {
  const source = mesh[instanceSource];
  checkCount(visible, source.capacity);
  source.count = mesh.count = visible;
  source.revision++;
}

export function unbindInstances(mesh) {
  if (!mesh?.[instanceSource]) return;
  mesh.count = 0;
  mesh.frustumCulled = mesh[instanceSource].cull;
  delete mesh[instanceSource];
}
