import { Group, MeshToonMaterial } from './three.core.js';

// The scene synchronizer traverses this group as ordinary meshes. Preserve
// the invalidation API but do not claim a native GPU render bundle exists.
export class BundleGroup extends Group {
  isBundleGroup = true;
  static = true;
  version = 0;
  set needsUpdate(value) {
    if (value) this.version++;
  }
}

export class MeshToonNodeMaterial extends MeshToonMaterial {
  isMeshToonNodeMaterial = true;
}
