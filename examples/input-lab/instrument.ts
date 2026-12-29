import * as T from '@tide3d/three';

// One persistent instrument. Only its transform and indicator lamps change.
export function instrument(scene: T.Scene) {
  const mint = 0x71ffe7,
    orange = 0xffab58;
  scene.background = new T.Color(0x081728);
  const sun = new T.DirectionalLight(0xe0f4ff, 3.7);
  sun.position.set(-6, 8, 4);
  const rim = new T.PointLight(0x63dbff, 64);
  rim.position.set(5, 2, -3);
  scene.add(sun, rim, new T.HemisphereLight(0xe0ffff, 0xd18676, 1.6));
  const alloy = (color: number) =>
    new T.MeshStandardMaterial({ color, roughness: 0.39, metalness: 0.35 });
  const unlit = (color: number) => new T.MeshBasicMaterial({ color });
  const steel = alloy(0x347398),
    white = alloy(0xc1e4f6),
    copper = alloy(0xe56a27);
  const lamp = unlit(mint),
    warm = unlit(orange),
    dial = unlit(0x41798e),
    grid = unlit(0x10283c);
  const box = new T.BoxGeometry();
  const ball = new T.SphereGeometry(1, 32, 16);
  const circle = (radius: number, thickness: number, material: T.Material) =>
    new T.Mesh(new T.TorusGeometry(radius, thickness, 12, 96), material);

  for (let i = -12; i <= 12; i++) {
    const h = new T.Mesh(box, grid),
      v = new T.Mesh(box, grid);
    h.scale.set(24, 0.011, 0.01);
    v.scale.set(0.011, 24, 0.01);
    h.position.set(0, i, -6);
    v.position.set(i, 0, -6);
    scene.add(h, v);
  }
  const scale = new T.Group();
  scale.position.z = -4.5;
  scale.add(circle(3.65, 0.013, dial), circle(4.16, 0.01, dial));
  for (let i = 0; i < 96; i++) {
    const a = (i * Math.PI) / 48;
    const tick = new T.Mesh(box, i % 24 === 0 ? warm : i % 4 === 0 ? lamp : dial);
    tick.position.set(3.9 * Math.cos(a), 3.9 * Math.sin(a), 0);
    tick.scale.set(i % 4 === 0 ? 0.28 : 0.11, i % 24 === 0 ? 0.08 : 0.028, 0.02);
    tick.rotation.z = a;
    scale.add(tick);
  }
  const rotor = new T.Group(),
    inner = new T.Group();
  scene.add(scale, rotor);
  rotor.add(circle(2.97, 0.15, steel), circle(3.16, 0.03, lamp), inner);
  inner.add(circle(2.37, 0.14, white), circle(2.18, 0.025, lamp));
  const core = new T.Group();
  core.rotation.x = 1.12;
  inner.add(core);
  core.add(circle(1.65, 0.19, copper), circle(1.87, 0.032, warm));
  for (const side of [-1, 1]) {
    const hinge = new T.Mesh(box, white);
    hinge.position.x = 2.68 * side;
    hinge.scale.set(0.62, 0.35, 0.34);
    const pin = new T.Mesh(ball, warm);
    pin.position.set(2.92 * side, 0, 0.13);
    pin.scale.setScalar(0.18);
    rotor.add(hinge, pin);
    const spindle = new T.Mesh(box, steel);
    spindle.position.x = 1.19 * side;
    spindle.scale.set(1.14, 0.23, 0.23);
    core.add(spindle);
  }
  const orb = new T.Mesh(new T.IcosahedronGeometry(0.87, 1), alloy(0x1f93a4));
  inner.add(orb, circle(1.06, 0.038, lamp));
  let phase = 0;
  return (dt: number, x: number, z: number, yaw: number, pitch: number, held: boolean) => {
    phase += dt * (held ? 4.8 : 0.72);
    rotor.position.set(x * 0.95, -z * 0.95, 0);
    rotor.rotation.set(0.38 + pitch * Math.PI, 0.42 + yaw * 2 * Math.PI, -0.58);
    inner.rotation.x = 0.64 + Math.sin(phase) * 0.34;
    orb.rotation.y = phase;
    orb.scale.setScalar(held ? 1.13 : 1);
    core.rotation.z = phase * 0.6;
    lamp.color.setHex(held ? orange : mint);
  };
}
