import * as T from '@tide3d/three';
import { NavGrid, type Level } from '@tide3d/engine';
import { gate } from './art';

export const origin = [-22, -23] as const;
const width = 45,
  height = 31;
type Cell = [number, number];
const cell = (x: number, z: number): Cell => [x - origin[0], z - origin[1]];
// Both Rust collision and A* use this shoreline. The three bridges are
// permanent. Only the north bridge gate can change walkability.
function land(x: number, z: number) {
  const ax = Math.abs(x);
  if (z === -2 && (ax === 2 || ax === 3)) return false;
  if (z === -3 && (ax === 15 || ax === 17)) return false;
  if (z <= -16 && Math.abs(z + 17) <= 1 && ax <= 1) return false;
  if (z === -16 && x === 3) return false;
  return (
    Math.hypot(x, z) < 5.7 ||
    Math.hypot(ax - 15, z) < 5.27 ||
    Math.hypot(x, z + 16) < 5.25 ||
    (ax <= 15 && Math.abs(z) <= 1) ||
    (ax <= 1 && z < 0 && z >= -14)
  );
}
function wall(level: Level, x: number, z: number, length: number) {
  const block = new T.Group();
  block.position.set(x, 0.3, z);
  level.add(block);
  return level.body(block, { type: 'static', size: [length, 2, 1] });
}
export function crossing(level: Level, restored: boolean) {
  const grid = level.own(new NavGrid(width, height));
  const blocked: Cell[] = [];
  for (let j = 0; j < height; j++) {
    const z = j + origin[1];
    let run = 0;
    for (let i = 0; i <= width; i++) {
      const x = i + origin[0];
      if (i < width && !land(x, z)) {
        blocked.push([i, j]);
        run++;
      } else if (run) {
        wall(level, x - (run + 1) / 2, z, run);
        run = 0;
      }
    }
  }
  grid.setBlockedCells(blocked);
  const passage = [cell(-1, -7), cell(0, -7), cell(1, -7)];
  const { frame, bars } = gate(level.root);
  level.register('north.gate', frame, ['passage']);
  const blocker = new T.Group();
  blocker.position.set(0, 0.3, -7);
  level.add(blocker);
  const door = level.barrier(blocker, {
    size: [3, 2, 1],
    grid,
    cells: passage,
    enabled: !restored,
  });
  let fraction = restored ? 1 : 0;
  bars.visible = !restored;
  return {
    grid,
    get open() {
      return fraction === 1;
    },
    lift(delta: number) {
      if (fraction >= 1) return false;
      fraction = Math.min(1, fraction + delta * 1.4);
      bars.position.y = -fraction * 2.8;
      if (fraction < 1) return false;
      // Transfer control only after the last bar has cleared the walkway.
      bars.visible = false;
      door.setEnabled(false);
      return true;
    },
  };
}
