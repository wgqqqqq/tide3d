import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';
import { Assets, ForgeCache } from '@tide3d/engine/forge';
import type { RoadNetwork } from '@tide3d/engine/kits';
import { COORDS, FOOTPATH, maskMeshes } from './world';
import { detailKit } from './details';
import { ocean, lanternPosition } from './dusk';
import { model } from './actors';

type Paint = ReturnType<ReturnType<typeof detailKit>>;

function avenues(p: Paint) {
  // Keep the driving surface at y = 0. Crosswalks meet the actual pedestrian
  // graph at +/- FOOTPATH on either side of each road junction.
  for (const street of COORDS)
    for (const vertical of [false, true]) {
      const strip = (
        paint: number,
        at: number,
        across: number,
        length: number,
        width: number,
        height: number,
      ) => {
        const x = street + across;
        p.paving(
          paint,
          vertical ? x : at,
          height - 0.025,
          vertical ? at : x,
          vertical ? width : length,
          0.05,
          vertical ? length : width,
        );
      };
      strip(0x293544, 0, 0, 280, 6.4, vertical ? -0.01 : -0.018);
      for (const side of [-1, 1]) {
        strip(0x697881, 0, side * FOOTPATH, 280, 2.36, 0.018);
        strip(0xa4aaa0, 0, side * 3.24, 280, 0.16, 0.054);
        strip(0xf4c963, 0, side * 0.145, 280, 0.095, 0.007);
        strip(0xb2bfbc, 0, side * 2.92, 280, 0.08, 0.012);
      }
      for (const cross of COORDS) {
        strip(0x31404e, cross, 0, 12.6, 12.6, vertical ? 0.06 : 0.053);
        for (const side of [-1, 1]) {
          strip(0xffc861, cross + side * 6, side * 1.57, 0.25, 2.5, 0.083);
          for (let j = -4; j <= 4; j++)
            strip(0xdddcc2, cross + side * FOOTPATH, j * 0.69, 1.62, 0.34, 0.079);
        }
      }
      for (const center of [-96, -32, 32, 96]) {
        for (const side of [-1, 1]) {
          for (let i = -4; i <= 4; i++)
            strip(0x525f66, center + i * 5.6, side * FOOTPATH, 0.085, 2.09, 0.026);
          for (const offset of [-16, 16]) {
            const along = center + offset;
            const across = street + side * 5.9;
            const x = vertical ? across : along;
            const z = vertical ? along : across;
            const arm = vertical ? 2.2 : 0.19;
            const depth = vertical ? 0.19 : 2.2;
            p.frame(0x253f52, x, 2.65, z, 0.2, 5.6, 0.2);
            p.frame(0x36596a, x, 0.6, z, 0.42, 1.2, 0.42);
            p.frame(
              0x3d515f,
              x - side * arm * 0.45,
              5.38,
              z - side * depth * 0.45,
              arm,
              0.21,
              depth,
            );
            p.lights(
              0xffdf9d,
              x - side * arm * 0.81,
              5.14,
              z - side * depth * 0.81,
              0.72,
              0.32,
              0.72,
            );
          }
        }
      }
    }
}

function docks(p: Paint) {
  // The tide channel cuts through both decks at x = -32. Only the bridges
  // provide a crossing between -39 and -25.
  for (const [lo, hi] of [
    [-156, -39],
    [-25, 156],
  ]) {
    const cx = (hi + lo) / 2;
    p.paving(0x445562, cx, -1.19, 0, hi - lo, 2.14, 308);
    for (const z of [-154, 154]) {
      p.frame(0x71818a, cx, -0.64, z, hi - lo, 1.58, 1.12);
      for (let x = lo + 2; x < hi; x += 5.6) {
        p.frame(0x253747, x, -0.47, z, 0.94, 2, 1.72);
        p.lights(0xffb049, x, 0.61, z, 0.95, 0.24, 1.75);
      }
    }
  }
  for (const x of [-155.5, -39.4, -24.6, 155.5]) {
    for (let z = -151; z < 154; z += 4.4) {
      p.frame(0x647682, x, -0.76, z, 0.88, 1.48, 4.31);
      p.paving(0xdec18c, x, -0.025, z, 0.88, 0.18, 4.26);
    }
  }
  for (const z of COORDS) {
    p.frame(0x476170, -32, -0.53, z, 15, 1, 12.2);
    for (const side of [-1, 1]) {
      const rail = z + side * 5.94;
      for (let i = -3; i <= 3; i++) {
        const x = -32 + i * 2.14;
        p.frame(0x21465b, x, 0.38, rail, 0.23, 1.44, 0.21);
        p.frame(0xdf7642, x, 0.66, rail, 2.13, 0.39, 0.2);
        p.lights(0xffcc74, x, 1.12, rail, 0.27, 0.25, 0.28);
      }
      p.frame(0x284c5c, -32, 1.02, rail, 15, 0.14, 0.19);
      p.paving(0xe19651, -32, 0.035, z + side * 3.04, 14, 0.08, 0.14);
    }
  }
  const colors = [0x277d88, 0xb84e36, 0x3b6379, 0xc4a067, 0xa94432];
  for (let i = 0; i < 29; i++) {
    const x = -140 + 9.9 * i;
    if (Math.abs(x + 32) < 13 || Math.abs(x + 74) < 10 || Math.abs(x - 48) < 10) continue;
    for (let s = 0; s < 1 + (i % 3); s++) {
      const y = 1.15 + s * 2.35;
      p.frame(colors[(i + s) % 5], x, y, 146, 8.8, 2.3, 3.2);
      for (let j = -4; j <= 4; j++) p.frame(0x38475d, x + j, y, 147.64, 0.075, 2.2, 0.09);
    }
  }
}

function outerHarbor(level: Level, p: Paint, black?: T.MeshBasicMaterial) {
  // The breakwater and navigation posts give the lantern beam a visible scale.
  for (let i = 0; i < 20; i++) {
    const z = -137 + 14.6 * i;
    p.frame(0x213647, 155.7, 0.43, z, 1.21, 1.12, 1.2);
    p.frame(0x9a582f, 155.7, 1.04, z, 1.43, 0.25, 1.43);
    p.lights(0xffc97b, 155.7, 1.24, z, 0.53, 0.19, 0.53);
    p.frame(0x4e6070, 151, 0.085, z, 5.1, 0.14, 0.19);
  }
  for (let i = 0; i < 5; i++) {
    const x = 176 + i * 5;
    const z = -20 - i * 21;
    p.frame(0xb3422f, x, -0.8, z, 1.62, 1.64, 1.62);
    p.frame(0xffc680, x, 0.6, z, 0.37, 1.81, 0.37);
    p.lights(0xff9550, x, 1.68, z, 0.63, 0.46, 0.63);
  }
  const reef = level.own(
    new T.InstancedMesh(
      level.own(new T.DodecahedronGeometry(1)),
      black ?? level.own(new T.MeshStandardMaterial({ color: 0x3b455b, roughness: 1 })),
      30,
    ),
  );
  const boulder = new T.Object3D();
  for (let i = 0; i < 30; i++) {
    const far = i >= 10;
    const k = (i * 17) % 31;
    boulder.position.set(
      far ? 145 + (i - 10) * 14 : 218 + i * 4.2,
      far ? -11 : -2.6,
      far ? -286 - k : -115 + k * 0.26,
    );
    boulder.scale.set(far ? 22 + k * 0.7 : 5.1, far ? 14 + k * 0.88 : 2.8 + 0.12 * k, far ? 29 : 8);
    boulder.rotation.y = i;
    boulder.updateMatrix();
    reef.setMatrixAt(i, boulder.matrix);
  }
  reef.computeBoundingSphere();
  level.add(reef);
  const hull = model();
  hull.box(0xa83527, 0, 0, 0, 8.2, 1.04, 2.96);
  hull.box(0x34445b, 0, 0.67, 0, 8.28, 0.33, 3.04);
  hull.box(0xe2c6a0, -0.8, 1.56, 0, 3.48, 1.61, 2.45);
  hull.box(0x305871, -0.8, 1.86, 0, 3.54, 0.61, 2.54);
  hull.box(0xf8bc5b, -0.8, 2.43, 0, 3.95, 0.26, 2.86);
  hull.box(0x9f552a, -2, 3.79, 0, 0.132, 3.16, 0.132);
  hull.box(0x395163, -2, 4.64, 0, 1.72, 0.1, 0.1);
  hull.box(0xde5028, -1.45, 5.27, 0, 1.11, 0.55, 0.1);
  const boat = new T.Mesh(
    level.own(hull.build()),
    black ?? level.own(new T.MeshStandardMaterial({ vertexColors: true })),
  );
  boat.position.set(193, -0.78, -59);
  boat.rotation.y = -0.38;
  level.add(boat);
  return (time: number) => {
    boat.position.y = -0.78 + 0.16 * Math.sin(time * 1.27);
    boat.rotation.z = 0.042 * Math.sin(time * 1.4);
  };
}

function gate() {
  // Red signal gantry. Freight which entered the lane before a closure can
  // still finish its crossing, and pedestrians retain both footpaths.
  const sign = model();
  for (const side of [-1, 1]) {
    sign.box(0xa6241b, 0, 1.53, 3.36 * side, 0.43, 3.16, 0.48);
    sign.box(0xffcb58, 0, 3.72, 3.36 * side, 0.67, 0.49, 0.65);
  }
  sign.box(0xd4352f, 0, 2.99, 0, 0.94, 0.83, 7.4);
  for (let i = -3; i <= 3; i++)
    sign.box(i % 2 === 0 ? 0xfff1be : 0xff5b36, 0, 3.06, i, 0.97, 0.59, 0.55);
  return sign.build();
}

export function mountHarborWaterfront(level: Level, roads: RoadNetwork, idPass: boolean) {
  const black = idPass ? level.own(new T.MeshBasicMaterial({ color: 0 })) : undefined;
  const waves = ocean(level, black);
  const scenery = new T.Group();
  const paint = detailKit(level, black)(scenery);
  const boat = outerHarbor(level, paint, black);
  docks(paint);
  avenues(paint);
  level.own(paint.build());
  level.add(scenery);

  const cache = level.own(new ForgeCache());
  const freighter = level.own(
    Assets.freighter({ length: 48, beam: 11, seed: 2026, cache, resolution: 64 }),
  );
  freighter.root.position.set(-51, -0.8, 174);
  freighter.root.rotation.y = -0.16;
  if (black) maskMeshes(freighter.root, black);
  level.add(freighter.root);
  for (const cx of [-74, 48]) {
    const crane = level.own(
      Assets.crane({ boomLength: 16, height: 18, seed: cx + 500, cache, resolution: 64 }),
    );
    crane.root.position.set(cx, 0, 146);
    if (black) maskMeshes(crane.root, black);
    level.add(crane.root);
  }

  const gateGeo = level.own(gate());
  const gateMat = black ?? level.own(new T.MeshBasicMaterial({ vertexColors: true }));
  const gates = roads.edges.map(([from, to]) => {
    const a = roads.nodes[from],
      b = roads.nodes[to];
    const signal = new T.Mesh(gateGeo, gateMat);
    signal.position.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2);
    signal.rotation.y = Math.atan2(a.z - b.z, b.x - a.x);
    signal.visible = false;
    level.add(signal);
    return signal;
  });

  const lamp = level.own(new T.MeshStandardMaterial({ color: 0x454f5e, roughness: 0.25 }));
  const lantern = new T.Mesh(level.own(new T.SphereGeometry(1.49, 24, 16)), black ?? lamp);
  lantern.position.copy(lanternPosition);
  level.add(lantern);
  return {
    update(timeSec: number) {
      waves(timeSec);
      boat(timeSec);
      freighter.update(timeSec);
      freighter.root.position.y -= 0.8;
    },
    lampVisible: () => lantern.visible,
    setLamp(ready: boolean, lit: boolean) {
      lantern.visible = ready;
      lamp.color.setHex(lit ? 0xfff1b0 : 0x454f5e);
      lamp.emissive.setHex(lit ? 0xffb830 : 0);
      lamp.emissiveIntensity = lit ? 3.8 : 0;
    },
    setClosures(closed: readonly number[]) {
      gates.forEach((gate, edge) => {
        gate.visible = closed.includes(edge);
      });
    },
    visibleGates() {
      return gates.flatMap((gate, edge) => (gate.visible ? [edge] : []));
    },
  };
}
