import { SceneBehavior } from '@tide3d/three';
import type { Motion } from './motion';

// Bind once. The input clock is the absolute simulation tick, including restarts.
export const graphMotion: Motion = (level, { tug, gyro, core, mines, sentries, beacon }) => {
  const motion = level.own(new SceneBehavior(({ time, input, bind }) => {
    const t = time.div(60);
    bind(tug.position, 'x', input('x'));
    bind(tug.position, 'z', input('z'));
    bind(tug.position, 'y', t.mul(4).sin().mul(0.07).add(1.63));
    bind(tug.rotation, 'y', input('yaw'));
    bind(beacon, 'intensity', t.mul(9).sin().mul(5).add(9).sub(7).mul(input('fault')).add(7));
    bind(gyro.rotation, 'y', t.mul(1.4));
    const size = input('count').mul(0.07).add(0.34).add(t.mul(5).sin().mul(0.02));
    for (const axis of ['x', 'y', 'z'] as const) bind(core.scale, axis, size);
    mines.forEach(({ ore }, i) => {
      bind(ore.position, 'y', t.mul(3).add(i).sin().mul(0.13).add(1.03));
      bind(ore.rotation, 'y', t.mul(1.72).add(i));
    });
    const angle = time.mul(Math.PI).div(262).add(0.53);
    for (const { side, body } of sentries) {
      bind(body.position, 'x', angle.sin().mul(side).mul(3.45));
      bind(body.position, 'y', 1.18);
      bind(body.position, 'z', angle.cos().mul(side).mul(3.45));
      bind(body.rotation, 'y', t.mul(3));
    }
  }));
  return s => motion.update(s.age, {
    x: s.x, z: s.z, yaw: s.yaw, count: s.delivered.length, fault: Number(s.fault > 0),
  });
};
