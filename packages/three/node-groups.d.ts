import { Group, MeshToonMaterial } from './index.js';
export class BundleGroup extends Group {
  readonly isBundleGroup: true;
  static: boolean;
  version: number;
  set needsUpdate(value: boolean);
}
export class MeshToonNodeMaterial extends MeshToonMaterial {
  readonly isMeshToonNodeMaterial: true;
}
