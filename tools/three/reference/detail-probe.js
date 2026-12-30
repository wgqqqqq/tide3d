// Test-only control. Preserve the same radius and force every occupied
// cell of a panoramic far-only request to use its original meshes.
import { WorldPartition } from '@tide3d/engine';

const update = WorldPartition.prototype.update;
WorldPartition.prototype.update = function (point, options) {
  const full = options?.near === -1 && options.far != null;
  return update.call(this, point, full ? { ...options, near: options.far } : options);
};
