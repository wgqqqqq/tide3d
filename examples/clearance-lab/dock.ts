import * as T from '@tide3d/three';

// All coordinates are in world units, with X along the test track.
export function dock(scene: T.Scene) {
  scene.background = new T.Color(0x102a43);
  const sun = new T.DirectionalLight(0xfff4de, 2.15);
  sun.position.set(-5, 10, 3);
  const rim = new T.PointLight(0x88daff, 70);
  rim.position.set(5, 5, -5);
  scene.add(sun, rim, new T.HemisphereLight(0xd9f3ff, 0x909aac, 1.55));

  const coat = (color: number) =>
    new T.MeshStandardMaterial({ color, roughness: 0.68, metalness: 0.15 });
  const ice = coat(0xb4cddb),
    steel = coat(0x425777),
    ink = coat(0x182c45),
    orange = coat(0xff592c);
  const lamp = (color: number) => new T.MeshBasicMaterial({ color });
  const mint = lamp(0x60ffdd),
    gold = lamp(0xffc15e),
    white = lamp(0xf1faff);
  const unit = new T.BoxGeometry();
  function block(
    node: T.Object3D,
    material: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const m = new T.Mesh(unit, material);
    m.position.set(x, y, z);
    m.scale.set(w, h, d);
    node.add(m);
    return m;
  }
  function loop(node: T.Object3D, material: T.Material, radius: number, thickness: number) {
    const hoop = new T.Mesh(new T.TorusGeometry(radius, thickness, 8, 56), material);
    node.add(hoop);
    return hoop;
  }

  // Ocean grid and loading platform.
  block(scene, coat(0x184364), 0, -1.71, 0, 90, 0.1, 80);
  const line = lamp(0x285977);
  for (let i = -13; i <= 13; i++) {
    block(scene, line, i * 1.25, -1.64, 0, 0.018, 0.01, 45);
    block(scene, line, 0, -1.64, i * 1.25, 45, 0.01, 0.018);
  }
  block(scene, ink, 0, -0.62, 0, 14, 1, 6.1);
  for (let i = -6; i <= 6; i++) {
    block(scene, steel, i, -0.09, 0, 0.97, 0.18, 5.65);
    for (const sign of [-1, 1]) {
      block(scene, ice, i, -0.42, sign * 3.05, 0.93, 0.5, 0.1);
      block(scene, ink, i, 0.015, sign * 1.95, 0.975, 0.02, 0.9);
      block(scene, ice, i, 0.035, sign * 1.7, 0.045, 0.02, 0.24);
      if (i % 3 === 0) block(scene, mint, i, -0.38, sign * 3.12, 0.5, 0.07, 0.025);
    }
  }
  for (const side of [-1, 1]) {
    block(scene, ink, side * 6.23, 0.08, 0, 0.24, 0.16, 5.52);
    block(scene, steel, 0, -0.66, side * 3.3, 1.86, 0.7, 2.8);
    for (const x of [-0.48, 0.48]) block(scene, ice, x, -0.1, side * 2.15, 0.12, 0.2, 4.25);
    const pad = loop(scene, side < 0 ? gold : mint, 1.09, 0.035);
    pad.position.set(5 * side, 0.04, 0);
    pad.rotation.x = Math.PI / 2;
    for (const end of [-1, 1]) {
      const x = 6.5 * end,
        z = side * 2.68;
      block(scene, ink, x, 0.06, z, 0.28, 0.98, 0.28);
      block(scene, orange, x, 0.61, z, 0.24, 0.18, 0.24);
      block(scene, white, x, 0.77, z, 0.2, 0.12, 0.2);
      block(scene, ice, end * 4.1, 0.02, side * 2.65, 3.9, 0.04, 0.12);
    }
  }
  const gates = [-1, 1].map((sign) => {
    const gate = new T.Group();
    gate.position.set(0, 1, sign * 1.7);
    block(gate, orange, 0, 0, 0, 0.8, 2, 2.4);
    block(gate, ink, 0, 1.01, 0, 0.76, 0.035, 2.29);
    for (let i = -3; i <= 3; i++)
      block(gate, orange, 0, 1.04, i * 0.29, 0.6, 0.04, 0.15).rotation.y = -0.32;
    for (const side of [-1, 1]) {
      block(gate, ink, 0.407 * side, 0, 0, 0.025, 1.44, 1.86);
      block(gate, ice, 0.43 * side, 0, 0, 0.05, 1.18, 1.74);
      for (let i = -1; i <= 1; i++) block(gate, steel, 0.46 * side, 0, i * 0.34, 0.03, 0.76, 0.14);
    }
    block(gate, gold, 0, 0, -sign * 1.205, 0.66, 1.92, 0.03);
    scene.add(gate);
    return gate;
  });
  const pod = new T.Group();
  const shell = new T.Mesh(new T.SphereGeometry(0.99, 36, 22), coat(0xffac18));
  pod.add(shell);
  const band = loop(pod, ink, 0.956, 0.054);
  band.rotation.x = 1.14;
  const visor = new T.Mesh(new T.SphereGeometry(1, 28, 16), ink);
  visor.position.set(0, 0.11, 0.84);
  visor.scale.set(0.71, 0.36, 0.21);
  pod.add(visor);
  for (const x of [-0.28, 0.28]) block(pod, mint, x, 0.12, 1.04, 0.1, 0.21, 0.045);
  pod.rotation.y = 0.36;
  const surveyor = pod.clone();
  surveyor.rotation.y = -Math.PI / 2;
  surveyor.scale.setScalar(0.53);
  const shadow = loop(scene, gold, 1, 0.038);
  shadow.rotation.x = Math.PI / 2;
  const beam = block(scene, mint, 0, 1, 0, 10, 0.045, 0.045);
  const rails = [-1, 1].map(() => block(scene, gold, 0, 0.06, 0, 10, 0.05, 0.055));
  const contact = new T.Mesh(new T.SphereGeometry(0.115, 16, 12), white);
  scene.add(pod, shadow, contact);
  const receiver = loop(scene, mint, 0.83, 0.088);
  receiver.rotation.y = Math.PI / 2;
  receiver.position.set(5.58, 1, 0);
  return {
    gates,
    surveyor,
    show(
      travel: number,
      radius: number,
      visibility: number,
      point: T.Vector3 | undefined,
      cameraMode: boolean,
    ) {
      surveyor.visible = cameraMode;
      beam.visible = pod.visible = shadow.visible = !cameraMode;
      pod.position.set(travel - 5, 1, 0);
      pod.scale.setScalar(radius);
      shadow.position.set(travel - 5, 0.065, 0);
      shadow.scale.setScalar(radius);
      beam.position.x = -5 + visibility / 2;
      beam.scale.x = visibility;
      rails.forEach((m, i) => (m.position.z = i ? radius : -radius));
      contact.visible = !cameraMode && !!point;
      if (point) contact.position.copy(point);
    },
  };
}
