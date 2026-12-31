import { SceneBehavior } from '@tide3d/three';
import type { Motion } from './motion';

// Bind once. The input clock is the absolute simulation tick, including restarts.
export const graphMotion: Motion = (level, { tug, gyro, core, mines, sentries, beacon }) => {
  const motion = level.own(new SceneBehavior(({ time, input, bind, transform }) => {
    const t = time.div(60);
    transform(tug, {
      position: { x: input('x'), y: t.mul(4).sin().mul(0.07).add(1.63), z: input('z') },
      rotation: { y: input('yaw') },
    });
    bind(beacon, 'intensity', t.mul(9).sin().mul(5).add(9).sub(7).mul(input('fault')).add(7));
    transform(gyro, { rotation: { y: t.mul(1.4) } });
    const size = input('count').mul(0.07).add(0.34).add(t.mul(5).sin().mul(0.02));
    transform(core, { scale: { x: size, y: size, z: size } });
    mines.forEach(({ ore }, i) => {
      transform(ore, {
        position: { y: t.mul(3).add(i).sin().mul(0.13).add(1.03) },
        rotation: { y: t.mul(1.72).add(i) },
      });
    });
    const angle = time.mul(Math.PI).div(262).add(0.53);
    for (const { side, body } of sentries) {
      transform(body, {
        position: { x: angle.sin().mul(side).mul(3.45), y: 1.18, z: angle.cos().mul(side).mul(3.45) },
        rotation: { y: t.mul(3) },
      });
    }
  }));
  return s => motion.update(s.age, {
    x: s.x, z: s.z, yaw: s.yaw, count: s.delivered.length, fault: Number(s.fault > 0),
  });
};
