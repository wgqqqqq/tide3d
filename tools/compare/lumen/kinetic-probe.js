// Diagnostic changes to a workload live here, never in an engine selector.
// Frozen layouts use the original JS matrices once so merging does not
// require reading poses back from the device or changing the authored scene.
import * as T from '@tide3d/three';
import { createKinetic } from '../../../examples/kinetic/kinetic.js';

function combine(scene, meshes, one) {
  const buckets = new Map();
  for (const mesh of meshes) {
    const material = one ? meshes[0].material : mesh.material;
    if (!buckets.has(material)) buckets.set(material, []);
    buckets.get(material).push(mesh);
  }
  for (const [material, members] of buckets) {
    const count = members.reduce((n, mesh) => n + mesh.count, 0);
    const result = new T.InstancedMesh(members[0].geometry, material, count);
    result.frustumCulled = false;
    let offset = 0;
    for (const m of members) {
      result.instanceMatrix.array.set(m.instanceMatrix.array, offset);
      offset += m.count * 16;
      scene.remove(m);
    }
    result.instanceMatrix.needsUpdate = true;
    scene.add(result);
  }
}

export function kineticProbe(renderer, mode) {
  const frozen = mode.startsWith('fixed');
  let root, view;
  const draw = createKinetic(
    {
      getDrawingBufferSize: (v) => renderer.getDrawingBufferSize(v),
      render(scene, camera) {
        if (!root) {
          root = scene;
          view = camera;
          const meshes = scene.children.filter((m) => m.isInstancedMesh);
          // Explicit render order retains application draw boundaries. Identical
          // orders preserve relative order without introducing material clones.
          if (mode === 'ordered') for (const m of meshes) m.renderOrder = 1;
          if (mode === 'basic') {
            const materials = new Map();
            for (const mesh of meshes) {
              const src = mesh.material;
              if (!materials.has(src))
                materials.set(src, new T.MeshBasicMaterial({ color: src.color }));
              mesh.material = materials.get(src);
            }
          }
          if (mode === 'small') {
            camera.zoom = 0.5;
            camera.updateProjectionMatrix();
          }
          if (mode === 'fixed-shared')
            for (const mesh of meshes) mesh.material = meshes[0].material;
          if (mode === 'fixed-one' || mode === 'fixed-grouped')
            combine(scene, meshes, mode === 'fixed-one');
        }
        renderer.render(scene, camera);
      },
    },
    undefined,
    !frozen && mode !== 'js',
  );
  return (_, t) => {
    if (frozen && root) renderer.render(root, view);
    else draw(frozen || mode === 'paused' ? 1.25 : t);
  };
}
