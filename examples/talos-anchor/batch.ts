import * as T from '@tide3d/three';

// Shared unit primitives let all static architectural parts across the scene
// bake into minimal InstancedMesh draw batches on three.js, WebGPU and Metal.
export const UNIT_BOX = new T.BoxGeometry(1, 1, 1);
export const UNIT_CYL8 = new T.CylinderGeometry(1, 1, 1, 8);
export const UNIT_CYL16 = new T.CylinderGeometry(1, 1, 1, 16);

interface Bucket {
  geo: T.BufferGeometry;
  mat: T.Material;
  castShadow: boolean;
  receiveShadow: boolean;
  matrices: T.Matrix4[];
}

// Bake a hierarchical static staging tree into world-space InstancedMesh
// batches keyed by (geometry, material, shadow flags). Preserves exact
// world transforms while reducing hundreds of scene nodes to ~15 draw calls.
export function bakeStaticGroup(source: T.Object3D, target: T.Object3D): void {
  source.updateMatrixWorld(true);
  const buckets = new Map<string, Bucket>();

  source.traverse((obj) => {
    const mesh = obj as T.Mesh & { isInstancedMesh?: boolean };
    if (!mesh.isMesh || mesh.isInstancedMesh) return;
    const mat = mesh.material as T.Material;
    const key = `${mesh.geometry.id}:${mat.id}:${mesh.castShadow ? 1 : 0}:${mesh.receiveShadow ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        geo: mesh.geometry,
        mat,
        castShadow: mesh.castShadow,
        receiveShadow: mesh.receiveShadow,
        matrices: [],
      };
      buckets.set(key, bucket);
    }
    bucket.matrices.push(mesh.matrixWorld.clone());
  });

  for (const b of buckets.values()) {
    if (b.matrices.length === 1) {
      const m = new T.Mesh(b.geo, b.mat);
      b.matrices[0].decompose(m.position, m.quaternion, m.scale);
      m.castShadow = b.castShadow;
      m.receiveShadow = b.receiveShadow;
      target.add(m);
    } else {
      const inst = new T.InstancedMesh(b.geo, b.mat, b.matrices.length);
      inst.castShadow = b.castShadow;
      inst.receiveShadow = b.receiveShadow;
      inst.frustumCulled = false;
      for (let i = 0; i < b.matrices.length; i++) {
        inst.setMatrixAt(i, b.matrices[i]);
      }
      inst.instanceMatrix.needsUpdate = true;
      target.add(inst);
    }
  }
}
