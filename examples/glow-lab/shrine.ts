import * as T from '@tide3d/three';

export function shrine(scene: T.Scene) {
  const skyLight = new T.HemisphereLight(0xffc8de, 0x847bff, 1.2);
  const sun = new T.DirectionalLight(0xffc9ac, 1.9);
  sun.position.set(4, 6, 5);
  scene.add(skyLight, sun);
  const box = new T.BoxGeometry(),
    sphere = new T.SphereGeometry(1, 24, 12),
    disk = new T.CylinderGeometry(1, 1, 1, 16);
  const peak = new T.ConeGeometry(1, 1, 6),
    paper = new T.CylinderGeometry(0.79, 1, 1, 9);
  const matte = (color: number) => new T.MeshStandardMaterial({ color });
  const flat = (color: number) => new T.MeshBasicMaterial({ color });
  const fire = (color: number, power: number) =>
    new T.MeshStandardMaterial({
      color: 0,
      emissive: color,
      emissiveIntensity: power,
      toneMapped: false,
      fog: false,
    });
  const lacquer = matte(0xde422c),
    cap = matte(0x1e1830),
    gold = matte(0xf89135),
    wood = matte(0x713850),
    warm = matte(0x783d53);
  const ember = fire(0xff9324, 3.4),
    candle = fire(0xffce70, 2.1),
    night = flat(0x191936);
  const far = flat(0x564071),
    middle = flat(0x362955);
  function item(
    g: T.BufferGeometry,
    m: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const mesh = new T.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    scene.add(mesh);
    return mesh;
  }
  function block(m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    return item(box, m, x, y, z, w, h, d);
  }
  // A low sun and overlapping ridgelines leave the center of the gate open.
  const moon = item(sphere, fire(0xffc17d, 1.42), 11.7, 6.6, -20, 2, 2, 2);
  for (let i = -7; i <= 7; i++) {
    const h = 1.58 + 0.55 * Math.abs(i) + 1.2 * Math.cos(1.8 * i + 0.63);
    item(peak, far, 3 * i, h / 2, -16 - (i % 4), 5.6, h, 3.6);
    item(peak, middle, 3 * i, 0.34 * h, -10 + (i % 2), 3, 0.68 * h, 2);
  }
  for (let side of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const x = side * (5 + i * 0.62),
        z = -2 - (i % 3) * 1.36;
      const h = 2.15 + 0.6 * Math.sin(5.1 * i) + 0.3 * i;
      for (let j = 0; j < 3; j++)
        item(
          peak,
          night,
          x,
          h * (0.32 + 0.22 * j),
          z,
          (0.24 - 0.04 * j) * h,
          h * 0.62,
          (0.24 - 0.04 * j) * h,
        );
    }
  }
  const water = flat(0x192653),
    glint = flat(0x5e6192),
    reflection = flat(0xc4605e);
  block(water, 0, -0.24, -8, 70, 0.4, 52);
  for (let i = 0; i < 140; i++) {
    const x = 8 * Math.cos(11 * i),
      z = 6 - ((37 * i) % 131) / 9;
    block(
      Math.abs(x - (3 - z * 0.2)) < 0.4 ? reflection : glint,
      x,
      0,
      z,
      0.12 + 0.3 * Math.abs(Math.sin(92 * i)),
      0.01,
      0.036,
    );
  }

  // A red lacquered wooden gate, with a dark curved cap, gold bands and cords.
  for (const side of [-1, 1]) {
    const x = 1.92 * side;
    item(disk, lacquer, x, 2.2, 0, 0.135, 4.6, 0.135);
    for (const y of [0.38, 3, 3.88, 4.06]) item(disk, gold, x, y, 0, 0.156, 0.082, 0.156);
    item(disk, cap, x, 0.36, 0, 0.18, 0.73, 0.18);
    item(disk, gold, x, 0.77, 0, 0.19, 0.052, 0.19);
    block(cap, x, 4.11, 0, 0.54, 0.18, 0.64);
    block(lacquer, side * 2.58, 4.41, 0, 1.38, 0.3, 0.55).rotation.z = 0.14 * side;
    block(cap, side * 2.66, 4.64, 0, 1.5, 0.18, 0.82).rotation.z = 0.14 * side;
  }
  block(lacquer, 0, 3.43, 0, 5.02, 0.23, 0.35);
  block(lacquer, 0, 4.32, 0, 3.92, 0.32, 0.55);
  block(cap, 0, 4.55, 0, 3.92, 0.18, 0.82);
  block(gold, 0, 3.88, 0.23, 0.58, 0.74, 0.08);
  block(cap, 0, 3.88, 0.29, 0.49, 0.65, 0.05);
  block(candle, 0, 3.88, 0.33, 0.21, 0.21, 0.08).rotation.z = 0.785;
  for (let i = -6; i <= 6; i++) {
    const next = (i + 0.5) / 7;
    block(gold, i * 0.29, 2.96 + 0.31 * next * next, 0.12, 0.31, 0.034, 0.025).rotation.z =
      next * 0.3;
    if (i % 2 === 0)
      block(candle, i * 0.29, 2.81 + 0.31 * next * next, 0.12, 0.09, 0.27, 0.03).rotation.z = -0.17;
  }
  function lamp(x: number, y: number, z: number, r: number, round = false) {
    item(round ? sphere : paper, round ? ember : candle, x, y, z, r, r * (round ? 1.26 : 2.1), r);
    for (const sign of [-1, 1])
      item(disk, cap, x, y + sign * r * 1.07, z, r * 0.68, r * 0.25, r * 0.68);
  }
  for (let side of [-1, 1]) {
    const x = 1.45 * side;
    block(cap, x, 3, 0, 0.024, 0.72, 0.024);
    lamp(x, 2.39, 0, 0.255, true);
    block(gold, x, 1.91, 0, 0.046, 0.32, 0.046);
    for (const [z, r] of [
      [5.4, 0.14],
      [3.45, 0.13],
      [1.5, 0.1],
      [-0.45, 0.09],
    ]) {
      const edge = 1.08 * side;
      block(cap, edge, 0.55, z, 0.13, 0.98, 0.13);
      block(gold, edge, 0.84, z, 0.17, 0.065, 0.17);
      lamp(edge, 1.07, z, r);
    }
    block(wood, 1.08 * side, 0.67, 3.18, 0.105, 0.12, 7.6);
  }
  for (let i = 0; i < 29; i++) block(i % 2 ? wood : warm, 0, 0.14, 7 - i * 0.31, 2.21, 0.21, 0.282);
  for (let i = 0; i < 19; i++) {
    const x = (2.68 + (i % 6) * 0.64) * (i % 2 ? 1 : -1),
      z = 4.8 - (i % 5) * 1.86,
      r = 0.14 + 0.065 * Math.cos(1.21 * i);
    lamp(x, r * 1.46, z, r);
    block(cap, x, 0.07, z, 2.45 * r, 0.09, 2.45 * r);
    for (let j = 0; j < 4; j++)
      block(
        reflection,
        x + 0.037 * Math.sin(i + j),
        0.028,
        z + r * (2.1 + 0.97 * j),
        r * (1.86 - j * 0.39),
        0.018,
        0.07,
      );
  }
  return moon;
}
