// A deformation snapshot belongs to a mesh in one view. Never attach it to
// shared geometry. Reuse resolved morph vertices or skin the rest mesh on
// the GPU with two palettes, without reading the rendered vertex buffer back.
import { BufferAttribute } from './three.core.js';
import { skinMatrix } from './skin.js';

const version = (a) => a.data?.version ?? a.version;
const usable = (a) => !a.isInterleavedBufferAttribute;

// At most 16 KiB of bone data plus the standard camera and draw uniforms.
// Four buckets bound shader variants independently of the number of rigs.
function paletteSize(mesh) {
  const n = mesh.skeleton.bones.length;
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  if (![position, skinIndex, skinWeight].every(usable)) return 0;
  return [16, 32, 64, 128].find((size) => size >= n) ?? 0;
}

export function motionLayout(object, positions) {
  if (positions) return 'vertices';
  if (object.isSkinnedMesh) return paletteSize(object);
  return object.morphTargetInfluences?.length ? 0 : 'rigid';
}

// Rotate the buffers only on change. On a cut both endpoints coincide and
// the caller invalidates the correspondence with a zero clip matrix.
export function snapshotVertices(pose, positions) {
  if (pose.source === positions && pose.revision === positions.version) return false;
  const next =
    pose.spare?.count === positions.count
      ? pose.spare
      : new BufferAttribute(new Float32Array(positions.count * 3), 3);
  next.array.set(positions.array);
  next.needsUpdate = true;
  pose.spare = pose.current;
  pose.current = next;
  pose.source = positions;
  pose.revision = positions.version;
  return true;
}

export function snapshotBones(pose, object) {
  const n = object.skeleton.bones.length;
  const next = pose.spare ?? new Float32Array(pose.layout * 16);
  let changed = !pose.current || pose.bones !== n;
  for (let i = 0; i < n; i++) {
    const values = skinMatrix(object, i).elements;
    for (let j = 0; j < 16; j++) {
      const k = i * 16 + j;
      next[k] = values[j];
      if (!changed && pose.current[k] !== next[k]) changed = true;
    }
  }
  if (changed) {
    pose.bones = n;
    pose.spare = pose.current;
    pose.current = next;
  } else pose.spare = next;
  return changed;
}

export function sameWeights(pose, geometry) {
  const { skinIndex, skinWeight } = geometry.attributes;
  const valid =
    pose.indices === skinIndex &&
    pose.weights === skinWeight &&
    pose.iv === version(skinIndex) &&
    pose.wv === version(skinWeight);
  pose.indices = skinIndex;
  pose.weights = skinWeight;
  pose.iv = version(skinIndex);
  pose.wv = version(skinWeight);
  return valid;
}

export function motionGeometry(draw, source, pose, moved) {
  if (pose.layout === 'rigid') return source;
  const g = draw.geometry;
  g.index = source.index;
  g.setDrawRange(source.drawRange.start, source.drawRange.count);
  const prior = moved && pose.spare ? pose.spare : pose.current;
  if (pose.layout === 'vertices') {
    g.setAttribute('position', pose.current);
    g.setAttribute('previousPosition', prior);
  } else {
    for (const name of ['position', 'skinIndex', 'skinWeight'])
      g.setAttribute(name, source.attributes[name]);
    draw.material.uniforms.bones.value = pose.current;
    draw.material.uniforms.priorBones.value = prior;
  }
  return g;
}

export function motionVertex(layout) {
  if (layout === 'rigid') return ['', 'p', 'p'];
  if (layout === 'vertices')
    return ['attribute vec3 previousPosition;', 'p', 'vec4(previousPosition,1.)'];
  // Match the compute skin stream. An unused joint index may be padding
  // outside the palette, and interpolating weight sums must not scale w.
  return [
    `attribute vec4 skinIndex; attribute vec4 skinWeight;
           uniform mat4 bones[${layout}], priorBones[${layout}];
           vec4 surfacePosition(vec4 p, bool prior) {
             vec3 result=vec3(0.);
             for(int j=0;j<4;j++){
               if(skinWeight[j]!=0.){
                 int index=int(skinIndex[j]);
                 mat4 joint=prior?priorBones[index]:bones[index];
                 result+=(joint*p).xyz*skinWeight[j];
               }
             }
             return vec4(result,1.);
           }`,
    'surfacePosition(p,false)',
    'surfacePosition(p,true)',
  ];
}
