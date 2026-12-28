// Evaluate r188's own morph and bone transforms. The host keeps its original
// geometry for picking, skeleton sharing and subsequent AnimationMixer ticks.
import { BufferAttribute, BufferGeometry, Vector3 } from './three.core.js';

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
  }
  return result;
}
