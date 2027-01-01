import * as T from '@tide3d/three';
import type { result } from './watch';

const views = ['MAP', 'STREET', 'QUAY'] as const;
export type View = (typeof views)[number];

export function harborCamera(camera: T.PerspectiveCamera) {
  const eye = new T.Vector3(),
    target = new T.Vector3(),
    aim = new T.Vector3();
  const ray = new T.Vector3();
  let view = 0;
  let initialized = false;
  return {
    get view(): View {
      return views[view];
    },
    cycle() {
      view = (view + 1) % views.length;
    },
    follow(x: number, z: number, tick: number, outcome: ReturnType<typeof result>) {
      if (outcome === 'won') {
        eye.set(173, 14, 18);
        target.set(165, 13, -25);
      } else if (outcome === 'lost' || view === 2) {
        const track = 10 * Math.sin(tick / 500);
        eye.set(-80 + track, 10, 229);
        target.set(-33, 10, 151);
      } else if (view === 1) {
        const east = x < 108;
        const direction = east ? 1 : -1;
        const across = Math.abs(z - 64 * Math.round(z / 64)) < 6.5;
        if (across) {
          eye.set(x - direction * 18, 6.2, z + 2);
          target.set(x + direction * 14, 1.6, z);
        } else {
          eye.set(x - 2, 6.2, z + 18);
          target.set(x, 1.6, z - 14);
        }
      } else {
        eye.set(x, 55, z + 16);
        target.set(x, 1, z - 10);
      }
      const blend = initialized && outcome === 'guard' ? 0.22 : 1;
      initialized = true;
      camera.position.lerp(eye, blend);
      aim.lerp(target, blend);
      camera.lookAt(aim);
      camera.updateMatrixWorld(true);
    },
    // Only the draw window changes. Project all corners through both ends
    // of the height interval, including the reflection in the water at -1.2.
    // Keep a full draw when the view crosses the horizon.
    drawWindow(aspect: number) {
      const scale = aspect / camera.aspect;
      const u = Math.max(1, scale);
      const v = Math.max(1, 1 / scale);
      let minX = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxZ = -Infinity;
      for (const x of [-u, u])
        for (const y of [-v, v]) {
          const origin = camera.position;
          ray.set(x, y, 0).unproject(camera).sub(origin);
          if (ray.y >= 0) return null;
          for (const h of [-5, 3]) {
            const k = (h - origin.y) / ray.y;
            const px = origin.x + k * ray.x;
            const pz = origin.z + k * ray.z;
            minX = Math.min(minX, px - 2);
            minZ = Math.min(minZ, pz - 2);
            maxX = Math.max(maxX, px + 2);
            maxZ = Math.max(maxZ, pz + 2);
          }
        }
      return { minX, minZ, maxX, maxZ };
    },
  };
}
