import * as T from '@tide3d/three';
import type { NetworkFlow } from '@tide3d/engine/kits';

export function fleet(scene: T.Scene, count: number) {
  function batch(w: number, h: number, d: number, y: number, z: number, color: number) {
    const part = new T.InstancedMesh(
      new T.BoxGeometry(w, h, d).translate(0, y, z),
      new T.MeshBasicMaterial({ color }),
      count,
    );
    part.frustumCulled = false;
    scene.add(part);
    return part;
  }
  const body = batch(1.52, 0.75, 3.1, 0.55, 0, 0xffffff);
  const roof = batch(1.32, 0.54, 1.85, 1.13, 0.08, 0x244661);
  const lights = batch(1.34, 0.25, 0.17, 0.73, -1.53, 0xfff9ae);
  const paint = [0xffcd23, 0xf66333, 0x93ffff, 0xfffbed, 0xff4844, 0x55efad, 0xffae28];
  const color = new T.Color();
  const marker = new T.Group();
  for (const x of [4, 16]) {
    for (let i = -2; i <= 2; i++) {
      const band = new T.Mesh(
        new T.BoxGeometry(0.65, 1.2, 1),
        new T.MeshBasicMaterial({ color: i % 2 ? 0xffffff : 0xff4d22 }),
      );
      band.position.set(x, 1.2, i);
      marker.add(band);
    }
  }
  scene.add(marker);
  const ids = new Int32Array(count).fill(-1);
  let previous: NetworkFlow['stats'] | undefined;
  return {
    enabled(visible: boolean) {
      body.visible = roof.visible = lights.visible = visible;
    },
    barriers(value: boolean) {
      marker.visible = value;
    },
    show(flow: NetworkFlow, closed: boolean) {
      marker.visible = closed;
      if (previous === flow.stats) return;
      let dirty = false;
      for (let i = 0; i < flow.stats.visible; i++) {
        const id = flow.idAt(i);
        if (ids[i] === id) continue;
        ids[i] = id;
        dirty = true;
        body.setColorAt(i, color.setHex(paint[id % paint.length]));
      }
      if (dirty && body.instanceColor) body.instanceColor.needsUpdate = true;
      previous = flow.stats;
      flow.sync(body, roof, lights);
    },
  };
}
