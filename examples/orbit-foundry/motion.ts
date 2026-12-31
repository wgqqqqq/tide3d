import type { Level } from '@tide3d/engine';
import type { buildYard } from './art';

type Flight = {
  age: number; x: number; z: number; yaw: number;
  delivered: readonly number[]; fault: number;
};
export type Motion = (level: Level, yard: ReturnType<typeof buildYard>) => (s: Flight) => void;

// Ordinary Three properties. The game owns collision detection, UI and effects
// independently of the motion implementation selected when opening the level.
export const scriptMotion: Motion = (_, { tug, gyro, core, mines, sentries, beacon }) => s => {
  const t = s.age / 60;
  tug.position.set(s.x, 1.63 + 0.07 * Math.sin(4 * t), s.z);
  tug.rotation.y = s.yaw;
  beacon.intensity = s.fault ? 9 + 5 * Math.sin(9 * t) : 7;
  gyro.rotation.y = 1.4 * t;
  core.scale.setScalar(0.34 + 0.07 * s.delivered.length + 0.02 * Math.sin(5 * t));
  mines.forEach(({ ore }, i) => {
    ore.position.y = 1.03 + Math.sin(3 * t + i) * 0.13;
    ore.rotation.y = t * 1.72 + i;
  });
  for (const { side, body } of sentries) {
    const angle = 0.53 + s.age * Math.PI / 262;
    body.position.set(side * Math.sin(angle) * 3.45, 1.18, side * Math.cos(angle) * 3.45);
    body.rotation.y = 3 * t;
  }
};
