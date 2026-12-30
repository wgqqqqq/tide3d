// Shared camera and standalone shader pass ordering. Work on draw records,
// never write material.side, object order or transforms back to the scene.
import { FrontSide, BackSide, DoubleSide } from './three.core.js';
import { instanceSource } from './instances.js';

// Controls use infinite render orders for handles. The view packet is
// finite f32 throughout, so preserve first/last ordering at its boundaries.
export const order = (x) => Math.min(3.4028234663852886e38, Math.max(-3.4028234663852886e38, x));

// Use the source center before expanding lines and sprites or splitting
// geometry for drawing. An InstancedMesh sorts once by its aggregate sphere,
// never by the transform of the first visible instance. For GPU-only
// streams without explicit bounds use the object origin without a readback.
export function sortDepth(object, center, clip) {
  const matrix = object.matrixWorld;
  const elements = matrix.__tideMatrixStorage ?? matrix.elements;
  if (object.isSprite || (object[instanceSource] && !object.boundingSphere)) {
    center.set(elements[12], elements[13], elements[14], 1);
  } else {
    const source = object.boundingSphere === undefined ? object.geometry : object;
    if (source.boundingSphere === null) source.computeBoundingSphere();
    center.copy(source.boundingSphere.center).applyMatrix4({ elements });
  }
  return center.applyMatrix4(clip).z;
}

// Affine world transforms have a [0, 0, 0, 1] last row. Reading the
// public elements getter on QuickJS exposes a mutable array, forcing the
// native tree to rescan every mesh even when its transform is unchanged.
export function reversesWinding(matrix) {
  const a = matrix.__tideMatrixStorage ?? matrix.elements;
  return (
    a[0] * (a[5] * a[10] - a[6] * a[9]) -
      a[4] * (a[1] * a[10] - a[2] * a[9]) +
      a[8] * (a[1] * a[6] - a[2] * a[5]) <
    0
  );
}

export function groupOrder(object) {
  let parent = object.parent;
  while (parent && !parent.isGroup) parent = parent.parent;
  return order(parent?.renderOrder ?? 0);
}

export function doublePass(object, material) {
  return (
    object.isMesh &&
    material.transparent &&
    material.side === DoubleSide &&
    !material.forceSinglePass &&
    !material.wireframe
  );
}

// The Rust color pass sorts built-ins by the same keys. Shader draws use
// their own command table. Both faces stay adjacent at the object's rank.
export function sortTargetDraws(draws, clip, center, counters) {
  let split = false;
  for (const item of draws) {
    const { o, m } = item;
    if (!m.transparent) continue;
    item.group = groupOrder(o);
    item.depth = sortDepth(o, center, clip);
    if (doublePass(o, m)) {
      split = true;
      item.side = reversesWinding(o.matrixWorld) ? FrontSide : BackSide;
      counters.transparentDoublePasses++;
    }
  }
  draws.sort(
    (a, b) =>
      Number(a.m.transparent) - Number(b.m.transparent) ||
      (a.m.transparent
        ? a.group - b.group ||
          order(a.o.renderOrder) - order(b.o.renderOrder) ||
          b.depth - a.depth ||
          a.o.id - b.o.id
        : a.o.renderOrder - b.o.renderOrder),
  );
  if (!split) return draws;
  const commands = [];
  for (const item of draws) {
    commands.push(item);
    if (item.side !== undefined)
      commands.push({ o: item.o, m: item.m, side: item.side === BackSide ? FrontSide : BackSide });
  }
  return commands;
}
