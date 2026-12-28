import * as THREE from '@tide3d/three';

const cream = 0xfff3d8,
  ink = 0x243654,
  coral = 0xff563c,
  gold = 0xffba31,
  mint = 0x52c79c;
const colors = new Map<number, THREE.MeshStandardMaterial>();
const cube = new THREE.BoxGeometry();
const ball = new THREE.IcosahedronGeometry(1, 1);
const cone = new THREE.CylinderGeometry(0, 1, 1, 7);
function shape(
  parent: THREE.Object3D,
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  geo: THREE.BufferGeometry = cube,
) {
  if (!colors.has(color))
    colors.set(color, new THREE.MeshStandardMaterial({ color, roughness: 1, flatShading: true }));
  const m = new THREE.Mesh(geo, colors.get(color));
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  parent.add(m);
  return m;
}

function island(scene: THREE.Scene, x: number, roof: number, n: number) {
  const g = new THREE.Group();
  scene.add(g);
  g.position.set(x, -2.05, 0);
  const rim = new THREE.CylinderGeometry(1.95, 1.8, 0.42, 10);
  shape(g, 0x34547c, 0, -1.16, 0, 1.83, 1.85, 1.8, cone).rotation.z = Math.PI;
  shape(g, 0x4980a0, 0, -0.48, 0, 1, 1, 1, rim);
  shape(g, 0x6bc09b, 0, -0.22, 0, 1, 1, 1, rim);
  for (let i = 0; i < 5; i++) {
    const a = i * 1.37;
    shape(
      g,
      0x507498,
      1.2 * Math.cos(a),
      -0.89 - i * 0.08,
      1.2 * Math.sin(a),
      0.44,
      0.58,
      0.49,
      ball,
    );
  }
  for (const s of [-1, 1]) {
    const h = s === 1 ? 0.9 : 1.3;
    shape(g, ink, s * 1.38, 0.2, -0.24, 0.09, 0.45, 0.09);
    shape(g, 0x146679, s * 1.38, h * 0.62, -0.24, 0.47, h, 0.47, cone);
    shape(g, 0x229482, s * 1.38, h * 0.97, -0.24, 0.38, h * 0.8, 0.38, cone);
    shape(g, 0xa5db77, s * 1.28, 0.14, 0.59, 0.33, 0.3, 0.33, ball);
  }
  const h = 0.7 + 0.28 * n;
  shape(g, cream, 0, h / 2, -0.75, 1.34, h, 0.76);
  shape(
    g,
    roof,
    0,
    h + 0.29,
    -0.75,
    1.05,
    0.68,
    0.77,
    new THREE.CylinderGeometry(0, 1, 1, 4, 1, false, Math.PI / 4),
  );
  shape(g, ink, -0.29, 0.25, -0.36, 0.33, 0.56, 0.04);
  shape(g, 0x3791ac, 0.27, h * 0.61, -0.36, 0.38, 0.28, 0.04);
  shape(g, cream, 0.27, h * 0.61, -0.325, 0.045, 0.3, 0.03);
  shape(g, cream, 0.27, h * 0.61, -0.325, 0.41, 0.045, 0.03);
  shape(g, gold, -0.2, 0.26, -0.32, 0.05, 0.05, 0.05, ball);
  shape(g, roof, 0.46, h + 0.4, -0.81, 0.2, 0.78, 0.24);
  shape(g, cream, 0.46, h + 0.78, -0.81, 0.26, 0.09, 0.3);
  for (const s of [-1, 1]) shape(g, cream, s * 0.91, 0.11, 0.75, 0.09, 0.25, 0.1);
  shape(g, ink, 0, 0.035, 0.72, 1.93, 0.09, 1);
  const pad = shape(g, cream, 0, 0.089, 0.72, 1.76, 0.035, 0.86);
  pad.material = pad.material.clone();
  shape(g, ink, 0, 0.112, 0.72, 0.48, 0.02, 0.08);
  shape(g, ink, 0, 0.116, 0.72, 0.08, 0.02, 0.48);
  return pad;
}

export function harbor(scene: THREE.Scene, stops: number[]) {
  const sun = new THREE.DirectionalLight(0xffebce, 2.3);
  sun.position.set(-5, 8, 4);
  scene.add(sun, new THREE.HemisphereLight(0xfffbfa, 0x827eac, 1.8));
  scene.background = new THREE.Color(0x7acada);
  const horizon = new THREE.PlaneGeometry(40, 18);
  const sky = [new THREE.Color(0x289cde), new THREE.Color(0xffdba5)];
  horizon.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(
      [sky[0], sky[0], sky[1], sky[1]].flatMap((c) => c.toArray()),
      3,
    ),
  );
  const backdrop = new THREE.Mesh(horizon, new THREE.MeshBasicMaterial({ vertexColors: true }));
  backdrop.position.set(0, -6, -15);
  scene.add(backdrop);
  for (let i = 0; i < 14; i++) {
    const cloud = new THREE.Group();
    cloud.position.set(((i * 5.38) % 24) - 12, ((i * 3.47) % 12) - 9, -10 + (i % 3));
    const scale = 0.42 + 0.18 * (i % 4);
    cloud.scale.set(scale * 1.4, scale * 0.78, scale);
    scene.add(cloud);
    for (let j = -2; j <= 2; j++)
      shape(cloud, 0xfff7ed, 0.69 * j, 0, 0, 0.94, 1.1 - 0.37 * Math.abs(j), 0.79, ball);
  }
  const pads = stops.map((x, i) => island(scene, x, [coral, 0x2f86c8, gold][i], i));
  const plane = new THREE.Group(),
    parcel = new THREE.Group(),
    guide = new THREE.Group();
  scene.add(plane, parcel, guide);
  // A scarlet mail plane with two pontoons and a spinning propeller.
  shape(plane, coral, 0, 0, 0, 1.13, 0.35, 0.36, ball);
  shape(plane, cream, 0.09, 0.04, 0, 0.89, 0.066, 0.37, ball);
  shape(plane, ink, 0.1, 0.24, 0, 0.48, 0.32, 0.27, ball);
  shape(plane, 0x95def2, 0.2, 0.33, 0, 0.34, 0.24, 0.28, ball);
  shape(plane, coral, -0.89, 0.26, 0, 0.34, 0.61, 0.14).rotation.z = 0.38;
  shape(plane, cream, -0.89, 0.32, 0, 0.38, 0.11, 0.15).rotation.z = 0.38;
  shape(plane, coral, -0.84, 0.06, 0, 0.42, 0.08, 1.01);
  shape(plane, gold, 0.08, 0.02, 0, 0.59, 0.12, 2.82);
  for (const s of [-1, 1]) {
    shape(plane, cream, 0.08, 0.02, 1.1 * s, 0.6, 0.13, 0.14);
    shape(plane, ink, 0.07, -0.28, s * 0.39, 0.13, 0.4, 0.1);
    shape(plane, cream, 0.08, -0.47, s * 0.39, 0.69, 0.11, 0.14, ball);
  }
  const prop = shape(plane, ink, 1.15, 0, 0, 0.066, 1.16, 0.12);
  shape(plane, gold, 1.23, 0, 0, 0.14, 0.14, 0.14, ball);
  shape(parcel, gold, 0, 0, 0, 0.53, 0.5, 0.53);
  shape(parcel, coral, 0, 0, 0, 0.115, 0.51, 0.54);
  shape(parcel, coral, 0, 0, 0, 0.54, 0.09, 0.54);
  shape(parcel, cream, 0, 0.92, 0, 0.67, 0.34, 0.53, ball);
  shape(parcel, coral, 0, 0.94, 0, 0.19, 0.34, 0.56, ball);
  for (const s of [-1, 1])
    shape(parcel, ink, s * 0.32, 0.46, 0, 0.024, 0.72, 0.024).rotation.z = -s * 0.44;
  for (let i = 0; i < 10; i++) shape(guide, 0xfcd34d, 0, -1.62 + 0.43 * i, 0, 0.068, 0.15, 0.07);
  const arrow = shape(scene, gold, 0, 0.03, 0.89, 0.32, 0.47, 0.32, cone);
  arrow.rotation.z = Math.PI;
  return {
    plane,
    prop,
    parcel,
    guide,
    arrow,
    light(target: number, aimed: boolean) {
      pads.forEach((pad, i) =>
        pad.material.color.setHex(i < target ? mint : i === target ? gold : cream),
      );
      colors.get(0xfcd34d)!.color.setHex(aimed ? 0x00ad71 : 0xe76e2e);
    },
  };
}
