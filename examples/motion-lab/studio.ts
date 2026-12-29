import * as T from '@tide3d/three';

export function studio(scene: T.Scene) {
  scene.background = new T.Color(0x0b1627);
  const key = new T.DirectionalLight(0xffefd3, 2.15);
  key.position.set(-2, 4, 3);
  const rim = new T.PointLight(0x87e5ff, 14);
  rim.position.set(0, 2, -0.5);
  scene.add(key, rim, new T.HemisphereLight(0xe6f5ff, 0x927582, 1.8));
  const surface = (color: number) =>
    new T.MeshStandardMaterial({ color, roughness: 0.56, metalness: 0.26 });
  const light = (color: number) => new T.MeshBasicMaterial({ color });
  const graphite = surface(0x17263c),
    alloy = surface(0x425873),
    rubber = light(0x091321);
  const ice = light(0x7bffe9),
    gold = light(0xffb345),
    white = light(0xfff3d2);
  const cube = new T.BoxGeometry();
  function add(
    parent: T.Object3D,
    shape: T.BufferGeometry,
    material: T.Material,
    x: number,
    y: number,
    z: number,
  ) {
    const mesh = new T.Mesh(shape, material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  function bar(
    parent: T.Object3D,
    material: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const b = add(parent, cube, material, x, y, z);
    b.scale.set(w, h, d);
    return b;
  }
  const disc = (r: number, h: number) => new T.CylinderGeometry(r, r, h, 64);
  const ring = (r: number, t: number) => new T.TorusGeometry(r, t, 8, 80);
  bar(scene, graphite, 0, -0.28, 0, 14, 0.1, 8);
  for (let i = -10; i <= 10; i++) {
    bar(scene, rubber, i * 0.4, -0.224, 0, 0.008, 0.01, 8);
    bar(scene, rubber, i * 0.4, 1, -1.8, 0.38, 6, 0.04);
  }
  for (const sign of [-1, 1]) {
    const x = sign * 0.89;
    const accent = sign > 0 ? ice : gold;
    add(scene, disc(0.81, 0.22), graphite, x, -0.13, 0);
    add(scene, disc(0.8, 0.035), alloy, x, -0.026, 0);
    add(scene, disc(0.79, 0.022), accent, x, -0.072, 0);
    add(scene, disc(0.46, 0.01), rubber, x, 0, 0).scale.x = 0.45;
    add(scene, ring(0.69, 0.009), accent, x, -0.004, 0).rotation.x = Math.PI / 2;
    const cx = sign * 1.09;
    add(scene, ring(0.81, 0.08), graphite, cx, 0.78, -1.03);
    add(scene, ring(0.72, 0.011), accent, cx, 0.78, -1.02);
    for (let i = 0; i < 48; i++) {
      const a = (i * Math.PI) / 24,
        major = i % 6 === 0;
      bar(
        scene,
        major ? accent : alloy,
        cx + Math.sin(a) * 0.816,
        0.78 + Math.cos(a) * 0.816,
        -0.938,
        major ? 0.035 : 0.014,
        major ? 0.103 : 0.04,
        0.018,
      ).rotation.z = -a;
    }
  }
  const baton = new T.Group();
  const shaft = new T.Group();
  baton.add(shaft);
  // Tilt the shaft across the wrist so its full length reads from the front.
  shaft.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(0.6, 0, 0.8));
  add(shaft, disc(0.031, 0.28), rubber, 0, 0, 0);
  add(shaft, disc(0.049, 0.055), alloy, 0, 0.122, 0);
  add(shaft, disc(0.038, 0.021), gold, 0, -0.135, 0);
  add(shaft, disc(0.029, 0.33), ice, 0, 0.315, 0);
  const beacon = add(shaft, new T.OctahedronGeometry(0.06), white, 0, 0.5, 0);
  return { baton, beacon };
}
