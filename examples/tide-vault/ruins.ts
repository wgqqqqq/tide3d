import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

// Every resource here belongs to this island. The player and save slot survive travel.
export function ruins(level: Level<'physics'>, night: boolean) {
  const root = level.root;
  const side = night ? -1 : 1;
  const stone = night ? 0x74588f : 0xe6be8c,
    edge = night ? 0x342950 : 0x215071;
  const trim = night ? 0xff9950 : 0xffdc8a,
    sea = night ? 0x323264 : 0x149fb3;
  const sky = night ? 0xffafda : 0xd2faff;
  const sun = new T.DirectionalLight(sky, night ? 1.9 : 2.35);
  sun.position.set(-6, 11, 5);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -11, right: 11, bottom: -10, top: 10 });
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.035;
  root.add(
    sun,
    new T.HemisphereLight(night ? 0xd3b6ff : 0xfff7e6, night ? 0x7485d7 : 0x80b9bf, 1.55),
  );
  const cube = level.own(new T.BoxGeometry());
  const rock = level.own(new T.DodecahedronGeometry(1));
  const prism = level.own(new T.OctahedronGeometry());
  const ring = level.own(new T.TorusGeometry(1, 0.08, 6, 32));
  const disk = level.own(new T.CylinderGeometry(1, 1, 1, 12));
  const tooth = level.own(new T.ConeGeometry(1, 1, 5));
  function paint(c: number, lit = false) {
    return level.assets.load(String(c) + '/' + lit, () =>
      level.own(
        lit
          ? new T.MeshBasicMaterial({ color: c })
          : new T.MeshStandardMaterial({ color: c, roughness: 0.84 }),
      ),
    );
  }
  type Tint = number | T.Material;
  function put(
    parent: T.Object3D,
    g: T.BufferGeometry,
    c: Tint,
    x: number,
    y: number,
    z: number,
    w = 1,
    h = w,
    d = w,
  ) {
    const mesh = new T.Mesh(g, typeof c === 'number' ? paint(c) : c);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = mesh.receiveShadow = !(mesh.material instanceof T.MeshBasicMaterial);
    parent.add(mesh);
    return mesh;
  }
  const box = (c: Tint, x: number, y: number, z: number, w: number, h: number, d: number) =>
    put(root, cube, c, x, y, z, w, h, d);
  const neon = paint(night ? 0xff8463 : 0x5ffff2, true),
    gold = paint(0xffcc40, true),
    white = paint(0xfff8ae, true);
  const water = box(sea, 0, -1.64, 0, 100, 0.1, 110);
  water.castShadow = false;
  let seed = 901;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 180; i++) {
    const x = rand() * 27 - 13.5,
      z = rand() * 23 - 14;
    if (Math.abs(x) < 7.9 && Math.abs(z) < 3.6) continue;
    box(
      i % 6 ? (night ? 0x5255a1 : 0x37bfbb) : neon,
      x,
      -1.57,
      z,
      rand() * 1.1 + 0.2,
      0.018,
      0.045,
    ).castShadow = false;
  }
  for (let i = -7; i <= 7; i++)
    put(
      root,
      rock,
      i % 2 ? edge : night ? 0x544577 : 0x367283,
      i,
      -1.3,
      0,
      1.4,
      1.26,
      4 + rand() * 0.6,
    );
  box(edge, 0, -0.48, 0, 15.12, 0.8, 6.28);
  box(trim, 0, -0.29, 0, 15.2, 0.08, 6.36);
  for (let x = -7; x <= 7; x++)
    for (let z = -2.5; z < 3; z++) {
      const shade = rand();
      const c =
        shade < 0.15
          ? night
            ? 0x936e99
            : 0xf1d69d
          : shade < 0.52
            ? night
              ? 0x846393
              : 0xecc999
            : stone;
      box(c, x, -0.09, z, 0.977, 0.18, 0.975);
    }
  function volume(x: number, y: number, z: number, w: number, h: number, d: number) {
    const obj = new T.Group();
    obj.position.set(x, y, z);
    root.add(obj);
    level.body(obj, { type: 'static', size: [w, h, d] });
  }
  volume(0, -0.5, 0, 15, 1, 6.1);
  for (const sign of [-1, 1]) {
    volume(sign * 7.52, 1.5, 0, 0.16, 3, 6.4);
    volume(0, 1.5, sign * 3.06, 15, 3, 0.16);
    for (let i = -3; i <= 3; i++) box(edge, i * 2, 0.03, sign * 3.04, 1.95, 0.2, 0.21);
  }
  function column() {
    const col = new T.Group();
    put(col, cube, edge, 0, 0.17, 0, 0.96, 0.34, 0.96);
    put(col, cube, trim, 0, 0.39, 0, 0.75, 0.1, 0.75);
    put(col, cube, stone, 0, 1, 0, 0.64, 1.15, 0.64);
    put(col, cube, edge, 0, 1.65, 0, 0.82, 0.17, 0.82);
    put(col, cube, trim, 0, 1.79, 0, 0.9, 0.12, 0.9);
    put(col, cube, edge, 0, 1.92, 0, 0.73, 0.16, 0.73);
    put(col, prism, neon, 0, 2.3, 0, 0.2, 0.35, 0.2);
    put(col, cube, edge, 0, 1, 0.322, 0.17, 0.79, 0.03);
    put(col, cube, neon, 0, 1.0, 0.344, 0.06, 0.51, 0.03);
    return col;
  }
  for (const [x, z, s] of [
    [-6.8, -3.45, 1.16],
    [-3.3, -3.4, 0.7],
    [0.86, -3.48, 1.06],
    [6.7, -3.4, 1.3],
    [-7.32, 2.94, 0.45],
    [7.3, 3, 0.45],
  ]) {
    const col = level.assets.spawn('totem', column);
    col.position.set(x, -0.2, z);
    col.scale.setScalar(s);
    root.add(col);
  }
  for (const [x, z, s] of [
    [-8.1, -2.3, 1.1],
    [-5.25, -4.24, 1.3],
    [-0.68, -4.24, 0.8],
    [4.3, -4.44, 1.26],
    [7.98, -1.8, 1.2],
    [-7.9, 2.7, 0.8],
    [7.92, 2.95, 0.72],
    [-4, 3.6, 0.54],
    [2, 3.58, 0.55],
  ]) {
    put(root, rock, edge, x, -1.16, z, 1.3, 1.52, 1.2);
    for (let j = 0; j < 8; j++) {
      const a = (j * Math.PI) / 4;
      const leaf = put(
        root,
        prism,
        night ? (j % 2 ? 0xff6669 : 0xbd4779) : j % 2 ? 0x97dd57 : 0x25a865,
        x + 0.46 * s * Math.cos(a),
        0.41 * s,
        z + 0.46 * s * Math.sin(a),
        0.26 * s,
        (0.9 + rand() * 0.3) * s,
        0.24 * s,
      );
      leaf.rotation.order = 'YXZ';
      leaf.rotation.y = -a;
      leaf.rotation.z = -0.55 - rand() * 0.65;
    }
    put(root, prism, night ? neon : 0xff9244, x, 0.98 * s, z, 0.18, 0.46 * s, 0.18);
  }
  for (let i = 0; i < 38; i++) {
    const x = rand() * 14 - 7;
    put(
      root,
      rock,
      night ? (i % 2 ? 0xad4261 : 0xfb7956) : i % 2 ? 0x287e72 : 0x46ae57,
      x,
      -0.2,
      3.35 + 0.18 * rand(),
      0.12 + 0.3 * rand(),
      0.11 + 0.24 * rand(),
      0.38,
    );
  }
  function crystal() {
    const gem = new T.Group();
    put(gem, prism, 0xff8d16, 0, 0, 0, 0.38, 0.59, 0.38);
    put(gem, prism, gold, 0, 0.07, 0.12, 0.28, 0.46, 0.31);
    put(gem, ring, white, 0, 0, 0, 0.56);
    put(gem, prism, white, -0.09, 0.14, 0.4, 0.065, 0.15, 0.065);
    return gem;
  }
  const cores = [
    [-3.55, 1.5 * side],
    [0, -1.5 * side],
  ].map(([x, z], i) => {
    const item = level.assets.spawn('core', crystal);
    item.name = 'core-' + i;
    item.position.set(x, 0.94, z);
    root.add(item);
    put(root, disk, edge, x, 0.04, z, 0.5, 0.08, 0.5);
    put(root, disk, gold, x, 0.09, z, 0.35, 0.035, 0.35);
    return item;
  });
  const pad = box(0x133c68, 2.1, 0.065, -1.5 * side, 1.35, 0.13, 1.35);
  const cyan = paint(0x32ceff, true);
  const tile = box(cyan, 2.1, 0.15, -1.5 * side, 1.15, 0.07, 1.15);
  box(edge, 2.1, 0.2, -1.5 * side, 0.58, 0.05, 0.58).rotation.y = Math.PI / 4;
  box(cyan, 2.1, 0.24, -1.5 * side, 0.32, 0.05, 0.32).rotation.y = Math.PI / 4;
  const gate = new T.Group();
  gate.position.set(3.55, 0.85, 0);
  root.add(gate);
  for (const z of [-2.78, 2.78]) {
    const post = level.assets.spawn('totem', column);
    post.position.set(3.55, 0, z);
    post.scale.setScalar(0.77);
    root.add(post);
  }
  for (let i = -4; i <= 4; i++) put(gate, cube, edge, 0, 0, i * 0.57, 0.2, 1.7, 0.18);
  for (const y of [-0.59, 0.48]) put(gate, cube, trim, 0, y, 0, 0.28, 0.14, 5.15);
  put(gate, cube, paint(0xff6454, true), 0, 0.74, 0, 0.23, 0.07, 5.12);
  const portal = new T.Group();
  portal.position.set(5.8, 1.24, 0);
  root.add(portal);
  put(root, disk, edge, 5.8, 0.08, 0, 1.22, 0.16, 1.22);
  put(root, disk, trim, 5.8, 0.18, 0, 1, 0.08, 1);
  put(portal, ring, edge, 0, 0, 0, 1.26);
  const halo = put(portal, ring, trim, 0, 0, 0.12, 1.09);
  const runes = new T.Group();
  portal.add(runes);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    put(
      runes,
      cube,
      neon,
      1.27 * Math.cos(a),
      1.27 * Math.sin(a),
      0.07,
      0.23,
      0.23,
      0.24,
    ).rotation.z = a + 0.785;
  }
  const glow = new T.PointLight(night ? 0xff4e66 : 0x00ffde, 0, 4.5);
  glow.position.set(5.8, 1.48, 1);
  root.add(glow);
  const traps = (
    night
      ? [
          [4.55, 0, 5.3],
          [-2.2, 1.8, 2],
        ]
      : [[-2.42, -1.6, 2.1]]
  ).map(([x, z, span]) => {
    const trap = box(0x64203b, x, 0.035, z, 0.54, 0.07, span);
    trap.userData.span = span;
    for (let i = 0; i < Math.floor(span / 0.36); i++)
      put(
        root,
        tooth,
        paint(0xff5344, true),
        x,
        0.28,
        z - span * 0.5 + 0.2 + i * 0.36,
        0.18,
        0.47,
        0.18,
      );
    return trap;
  });
  level.onTick(({ tick }) => {
    for (const item of cores) if (item.visible) item.rotation.y = tick * 0.043;
    runes.rotation.z = tick * (glow.intensity > 0 ? 0.024 : 0.004);
    if (glow.intensity > 0 && gate.visible) {
      gate.position.y -= 0.11;
      if (gate.position.y < -1) gate.visible = false;
    }
  });
  return {
    cores,
    pad,
    gate,
    portal,
    traps,
    unlock() {
      halo.material = tile.material = paint(0x60ffb8, true);
      glow.intensity = 17;
    },
  };
}
