import * as T from '@tide3d/three';

type Point = [number, number, number];
const shell = (color: number, metalness = 0.28, roughness = 0.4) =>
  new T.MeshStandardMaterial({ color, metalness, roughness, side: T.DoubleSide });
const glow = (color: number, power: number) =>
  new T.MeshStandardMaterial({
    color: 0x000000,
    emissive: color,
    emissiveIntensity: power,
    side: T.DoubleSide,
  });

// Six points around each cross-section keep the glider's folds crisp.
function loft(frames: Point[]) {
  const v: number[] = [];
  let prev: Point[] = [];
  for (const [z, w, h] of frames) {
    const cur: Point[] = [
      [0, h, z],
      [w, 0.22 * h, z],
      [w * 0.84, -0.53 * h, z],
      [0, -0.8 * h, z],
      [-w * 0.84, -0.53 * h, z],
      [-w, 0.22 * h, z],
    ];
    if (prev.length) {
      for (let i = 0; i < cur.length; i++) {
        const j = (i + 1) % cur.length;
        v.push(...prev[i], ...cur[i], ...cur[j], ...prev[i], ...cur[j], ...prev[j]);
      }
    }
    prev = cur;
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

export function glider(scene: T.Scene) {
  const ship = new T.Group();
  scene.add(ship);
  const silver = shell(0xe2f0fd, 0.23, 0.27),
    scarlet = shell(0xe12611),
    charcoal = shell(0x142036, 0.44, 0.46),
    alloy = shell(0x646a88, 0.63, 0.34),
    gold = shell(0xfaaa2e),
    glass = shell(0x0e2d46, 0.82, 0.12),
    ion = glow(0x21eaff, 3.6),
    core = glow(0xd1fcff, 5),
    nav = glow(0xff3622, 3);
  function put(geo: T.BufferGeometry, m: T.Material, x: number, y: number, z: number) {
    const o = new T.Mesh(geo, m);
    o.position.set(x, y, z);
    ship.add(o);
    return o;
  }
  const cube = new T.BoxGeometry();
  function plate(m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const o = put(cube, m, x, y, z);
    o.scale.set(w, h, d);
    return o;
  }
  put(
    loft([
      [-2.8, 0.02, 0.02],
      [-1, 0.48, 0.38],
      [0.14, 0.72, 0.46],
      [1.18, 0.53, 0.36],
      [1.73, 0.13, 0.14],
      [1.74, 0, 0],
    ]),
    silver,
    0,
    0,
    0,
  );
  put(
    loft([
      [-2.77, 0.012, 0.06],
      [-0.95, 0.19, 0.39],
      [0.14, 0.29, 0.47],
      [1.21, 0.23, 0.377],
      [1.69, 0, 0],
    ]),
    scarlet,
    0,
    0.018,
    0,
  );
  put(
    loft([
      [-1.96, 0, 0],
      [-1.16, 0.28, 0.42],
      [-0.64, 0.34, 0.52],
      [0.13, 0.15, 0.29],
      [0.19, 0, 0],
    ]),
    glass,
    0,
    0.174,
    0,
  );
  put(
    loft([
      [-0.59, 0.085, 0.057],
      [0.17, 0.26, 0.35],
      [1.17, 0.19, 0.26],
      [1.61, 0, 0],
    ]),
    charcoal,
    0,
    0.258,
    0,
  );
  for (let i = 0; i < 4; i++)
    plate(alloy, 0, 0.59 - i * 0.033, 0.39 + i * 0.167, 0.34, 0.035, 0.075);
  const flames: T.Mesh[] = [];
  const outer = new T.CylinderGeometry(0.316, 0.282, 0.387, 12),
    middle = new T.CylinderGeometry(0.257, 0.257, 0.1, 12),
    inner = new T.CylinderGeometry(0.186, 0.186, 0.08, 12),
    nozzle = new T.TorusGeometry(0.269, 0.026, 6, 18),
    jet = new T.ConeGeometry(0.155, 1, 12);
  for (const side of [-1, 1]) {
    // Arrowhead wing with inset stripe and folded tip.
    const tip = side * 2.83;
    function wing(m: T.Material, x: number, y: number, z: number, w: number, d: number) {
      const o = plate(m, side * x, y, z, w, 0.092, d);
      o.rotation.order = 'ZXY';
      o.rotation.y = -side * 0.52;
      o.rotation.z = 0.068 * side;
    }
    wing(charcoal, 1.55, -0.035, 0.412, 2.82, 1.0);
    wing(silver, 1.57, 0.01, 0.312, 2.82, 0.86);
    wing(scarlet, 1.61, 0.067, 0.405, 2.73, 0.13);
    wing(alloy, 1.42, -0.075, 0.616, 2.61, 0.8);
    wing(ion, 1.58, -0.047, 0.83, 2.34, 0.052);
    plate(scarlet, tip, 0.184, 1.07, 0.128, 0.178, 1.33);
    plate(charcoal, tip, 0.05, 1.25, 0.109, 0.14, 0.71);
    plate(nav, tip, 0.177, 1.75, 0.114, 0.114, 0.063);
    const x = 0.862 * side;
    const body = loft([
      [-1.47, 0.1, 0.093],
      [-0.41, 0.339, 0.31],
      [0.461, 0.414, 0.39],
      [1.265, 0.36, 0.32],
      [1.4, 0.252, 0.28],
    ]);
    put(body, silver, x, 0, 0);
    put(
      loft([
        [-1.49, 0.074, 0.115],
        [-0.41, 0.15, 0.339],
        [0.47, 0.19, 0.427],
        [1.21, 0.09, 0.343],
      ]),
      scarlet,
      x,
      0,
      0,
    );
    put(outer, charcoal, x, 0.003, 1.384).rotation.x = Math.PI * 0.5;
    put(middle, alloy, x, 0.003, 1.57).rotation.x = Math.PI * 0.5;
    put(inner, ion, x, 0.003, 1.596).rotation.x = Math.PI * 0.5;
    put(nozzle, ion, x, 0.003, 1.608);
    const plume = put(jet, core, x, 0.003, 1.83);
    plume.rotation.x = Math.PI * 0.5;
    flames.push(plume);
    plate(gold, side * 1.215, 0.062, 0.853, 0.12, 0.14, 0.23);
    plate(charcoal, side * 1.277, 0.11, 0.58, 0.12, 0.18, 0.91);
    // Canted tail stabilizers.
    const fin = plate(silver, side * 1.375, 0.493, 0.947, 0.09, 0.932, 0.712);
    fin.rotation.order = 'ZXY';
    fin.rotation.z = -0.344 * side;
    fin.rotation.x = 0.535;
    const cap = plate(scarlet, side * 1.509, 0.858, 1.179, 0.108, 0.246, 0.688);
    cap.rotation.copy(fin.rotation);
    plate(nav, side * 1.526, 0.908, 1.581, 0.089, 0.07, 0.046);
  }
  plate(charcoal, 0, 0.015, 1.615, 0.697, 0.185, 0.2);
  plate(nav, 0, 0.035, 1.725, 0.562, 0.053, 0.04);
  const badges = Array.from({ length: 6 }, (_, i) =>
    plate(
      charcoal,
      (i < 3 ? -1 : 1) * (1.48 + (i % 3) * 0.22),
      0.151 + (i % 3) * 0.012,
      0.52 + (i % 3) * 0.125,
      0.118,
      0.056,
      0.217,
    ),
  );
  return {
    ship,
    progress(n: number) {
      badges.forEach((b, i) => {
        b.material = i < n ? ion : charcoal;
      });
    },
    jetPower(t: number, thrust: number) {
      for (const f of flames) {
        f.scale.y = 0.26 + thrust * (0.92 + 0.12 * Math.sin(53 * t));
        f.position.z = 1.63 + f.scale.y * 0.5;
      }
    },
  };
}
