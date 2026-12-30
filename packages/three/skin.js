// Evaluate r188's own morph and bone transforms. The host keeps its original
// geometry for picking, skeleton sharing and subsequent AnimationMixer ticks.
import { BufferAttribute, BufferGeometry, Matrix4, SkinnedMesh, Vector3 } from './three.core.js';

export function hasPose(mesh) {
  return mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length > 0;
}

// Bone motion has no BufferAttribute version. Cache the inputs read by
// getVertexAttribute so a still pose does not re-upload on camera changes.
export function appendPose(mesh, stamp, version) {
  const { attributes, morphAttributes, morphTargetsRelative } = mesh.geometry;
  if (mesh.isSkinnedMesh) {
    const { bones, boneInverses } = mesh.skeleton ?? {};
    const { skinIndex, skinWeight, position } = attributes;
    if (
      !bones?.length ||
      bones.length !== boneInverses?.length ||
      ![skinIndex, skinWeight].every((a) => a?.itemSize === 4 && a.count === position.count)
    )
      throw new Error(
        'Tide3D: expected a bound skeleton and four skin indices and weights per vertex',
      );
    stamp.push(skinIndex, version(skinIndex), skinWeight, version(skinWeight));
    stamp.push(...mesh.bindMatrix.elements, ...mesh.bindMatrixInverse.elements);
    for (let i = 0; i < bones.length; i++)
      stamp.push(...bones[i].matrixWorld.elements, ...boneInverses[i].elements);
  }
  if (mesh.morphTargetInfluences) {
    stamp.push(morphTargetsRelative, ...mesh.morphTargetInfluences);
    for (const [name, targets] of Object.entries(morphAttributes)) {
      if (name !== 'position' && name !== 'normal')
        throw new Error('Tide3D: only position and normal morph targets are supported');
      stamp.push(name);
      for (const a of targets) stamp.push(a, version(a));
    }
  }
}

export function posedGeometry(mesh, batch) {
  const source = mesh.geometry;
  const result = (batch.pose ??= new BufferGeometry());
  result.index = source.index;
  const v = new Vector3();
  for (const name of ['position', 'normal']) {
    const src = source.attributes[name];
    if (!src) {
      result.deleteAttribute(name);
      continue;
    }
    let dst = result.attributes[name];
    if (dst?.count !== src.count) {
      dst = new BufferAttribute(new Float32Array(src.count * 3), 3);
      result.setAttribute(name, dst);
    }
    for (let i = 0; i < src.count; i++) {
      mesh.getVertexAttribute(name, i, v);
      if (name === 'normal') v.normalize();
      dst.setXYZ(i, v.x, v.y, v.z);
    }
    dst.needsUpdate = true;
  }
  return result;
}

// The CPU route remains the reference for morphs, packed normal/tint lanes,
// custom vertex getters and backends without a compute stream (e.g. packets).
const weightCache = new WeakMap();
function normalizedWeights(weights, version) {
  const revision = version(weights);
  const cached = weightCache.get(weights);
  if (cached && cached.revision === revision && cached.array === weights.array) return cached.valid;
  let valid = true;
  for (let i = 0; i < weights.count && valid; i++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const w = weights.getComponent(i, k);
      if (!(w >= 0)) valid = false;
      sum += w;
    }
    if (Math.abs(sum - 1) > 0.000008) valid = false;
  }
  weightCache.set(weights, { revision, array: weights.array, valid });
  return valid;
}

export function skinStream(mesh, backend, material, stamp, version) {
  if (
    !backend.pose ||
    !mesh.isSkinnedMesh ||
    mesh.morphTargetInfluences?.length ||
    mesh.getVertexAttribute !== SkinnedMesh.prototype.getVertexAttribute ||
    mesh.applyBoneTransform !== SkinnedMesh.prototype.applyBoneTransform ||
    ((material.map || material.roughnessMap || material.metalnessMap || material.normalMap) &&
      (material.vertexColors || material.aoMap))
  )
    return false;
  const { bones, boneInverses } = mesh.skeleton ?? {};
  const { skinIndex, skinWeight, position, normal } = mesh.geometry.attributes;
  if (
    !normal ||
    !bones?.length ||
    bones.length !== boneInverses?.length ||
    ![skinIndex, skinWeight].every((a) => a?.itemSize === 4 && a.count === position.count) ||
    position.count > 1048576 ||
    !normalizedWeights(skinWeight, version)
  )
    return false;
  stamp.push('gpu', bones.length, skinIndex, version(skinIndex), skinWeight, version(skinWeight));
  return true;
}

export function restPose(mesh, data, vertices) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const rest = new Float32Array(data.length * 2);
  for (let i = 0; i < rest.length / 16; i++) {
    const j = vertices ? vertices[i] : i;
    const k = i * 16;
    for (let a = 0; a < 8; a++) rest[k + a] = data[i * 8 + a];
    for (let a = 0; a < 4; a++) {
      rest[k + 8 + a] = skinIndex.getComponent(j, a);
      rest[k + 12 + a] = skinWeight.getComponent(j, a);
    }
  }
  return rest;
}

const matrix = new Matrix4(),
  empty = new Float32Array();
export function skinMatrix(mesh, i) {
  return matrix
    .multiplyMatrices(mesh.bindMatrixInverse, mesh.skeleton.bones[i].matrixWorld)
    .multiply(mesh.skeleton.boneInverses[i])
    .multiply(mesh.bindMatrix);
}

export function syncPose(mesh, batch, backend, counters, rest = empty) {
  const { bones, boneInverses } = mesh.skeleton;
  if (backend.createSkinPalette && Array.isArray(bones) && Array.isArray(boneInverses)) {
    if (rest.length || !batch.skin) batch.skin = backend.createSkinPalette(batch.id);
    const revision = batch.geometry;
    batch.geometry = null;
    const sent = batch.skin(rest, bones, boneInverses, mesh.bindMatrixInverse, mesh.bindMatrix);
    batch.geometry = revision;
    counters.transferCalls++;
    if (sent != null) {
      batch.palette = null;
      counters.gpuSkins++;
      counters.nativeBones += bones.length;
      if (sent) {
        counters.poseUpdates++;
        counters.poseBytes += bones.length * 64;
        counters.nativePoseBytes += bones.length * 64;
        counters.geometryBytes += rest.byteLength;
      }
      return;
    }
  }
  // Custom matrix storage and backends without a native palette retain the
  // original JS path. Switching representations requires one full upload.
  batch.skin = null;
  let changed = rest.length > 0 || !batch.palette;
  const palette = changed ? new Float32Array(16 * bones.length) : batch.palette;
  for (let i = 0; i < bones.length; i++) {
    skinMatrix(mesh, i);
    for (let j = 0; j < 16; j++) {
      const value = Math.fround(matrix.elements[j]);
      if (palette[i * 16 + j] !== value) changed = true;
      palette[i * 16 + j] = value;
    }
  }
  counters.gpuSkins++;
  if (!changed) return;
  // Do not reuse a half-published revision after a backend error.
  const revision = batch.geometry;
  batch.geometry = null;
  backend.pose(batch.id, rest, palette);
  batch.palette = palette;
  batch.geometry = revision;
  counters.poseUpdates++;
  counters.transferCalls++;
  counters.poseBytes += palette.byteLength;
  counters.transferBytes += palette.byteLength;
  counters.geometryBytes += rest.byteLength;
}
