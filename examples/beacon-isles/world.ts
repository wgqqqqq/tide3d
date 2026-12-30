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
function wall(level: Level<'physics'>, x: number, z: number, length: number) {
  const block = new T.Group();
  block.position.set(x, 0.3, z);
  level.add(block);
  return level.body(block, { type: 'static', size: [length, 2, 1] });
}
export function crossing(level: Level<'physics'>, restored: boolean) {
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
  const { frame, bars, showDurability } = gate(level.root);
  level.register('north.gate', frame, ['passage']);
  // Legacy saves only record whether the gate has ever opened.
  let hp = 3, fraction = restored ? 1 : 0;
  level.persist<{ hp: number; open: boolean }>('north.gate', {
    save: () => ({ hp, open: fraction === 1 }),
    restore(state) {
      if (!state || !Number.isInteger(state.hp) || state.hp < 0 || state.hp > 3) return;
      if (typeof state.open !== 'boolean' || (state.open ? !restored : !state.hp)) return;
      hp = state.hp;
      fraction = state.open ? 1 : 0;
    },
  });
  const blocker = new T.Group();
  blocker.position.set(0, 0.3, -7);
  level.add(blocker);
  const door = level.barrier(blocker, {
    size: [3, 2, 1],
    grid,
    cells: passage,
    enabled: fraction < 1,
  });
  function sync() {
    bars.position.y = -fraction * 2.8;
    bars.visible = fraction < 1;
    showDurability(hp);
    if (door.enabled !== bars.visible) door.setEnabled(bars.visible);
  }
  sync();
  level.inspect('gate', () => ({
    hp, open: !door.enabled, blocked: grid.isBlocked(...passage[1]), fraction,
  }));
  return {
    grid,
    get hp() {
      return hp;
    },
    get open() {
      return !door.enabled;
    },
    hit() {
      if (!hp) return;
      if (--hp === 0) fraction = 1;
      sync();
    },
    repair() {
      hp = 3;
      sync();
    },
    close(player: T.Object3D, courier: T.Object3D) {
      const overlaps = ({ position }: T.Object3D, radius: number) =>
        Math.abs(position.x - blocker.position.x) < 1.5 + radius &&
        Math.abs(position.z - blocker.position.z) < 0.5 + radius;
      // Leave the courier room to reach the next cell centre before replanning.
      if (!hp || overlaps(player, 0.26) || overlaps(courier, 0.55)) return false;
      fraction = 0;
      sync();
      return true;
    },
    lift(delta: number) {
      if (fraction >= 1) return false;
      fraction = Math.min(1, fraction + delta * 1.4);
      sync();
      return fraction === 1;
    },
  };
}
