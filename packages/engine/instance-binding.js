// The renderer consumes a borrowed Rust source. Keep the original private key
// so regional bindings can still be used with immediate predecessor hosts.
export const instanceSource = Symbol.for('tide3d.network.regions');

export function bindInstances(world, kind, mesh, capacity, visible) {
  if (mesh?.[instanceSource]) throw Error('InstancedMesh already bound');
  if (
    !mesh?.isInstancedMesh ||
    mesh.instanceMatrix.count < capacity ||
    mesh.instanceColor ||
    mesh.morphTexture ||
    mesh.material?.isShaderMaterial
  )
    throw TypeError(
      'Expected a full-capacity InstancedMesh without per-instance colors, morphs or custom shaders',
    );
  const matrix = mesh.instanceMatrix;
  const source = {
    world,
    kind,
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
  source.count = mesh.count = visible;
  source.revision++;
}

export function unbindInstances(mesh) {
  if (!mesh) return;
  mesh.count = 0;
  mesh.frustumCulled = mesh[instanceSource].cull;
  delete mesh[instanceSource];
}
