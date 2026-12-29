import * as T from '@tide3d/three';

export const ink = 0x0b152b,
  mint = 0x75f5dc,
  gold = 0xffbb57,
  violet = 0xd6a4ff;
export function station(scene: T.Scene) {
  scene.background = new T.Color(ink);
  const sun = new T.DirectionalLight(0xffedcf, 2.25);
  sun.position.set(-4, 5, 3);
  const rim = new T.PointLight(0x94d6ff, 13);
  rim.position.set(0, 2, -0.8);
  scene.add(sun, rim, new T.HemisphereLight(0xd6e5ff, 0x99839d, 1.7));
  const matte = (color: number) => new T.MeshBasicMaterial({ color });
  const alloy = new T.MeshStandardMaterial({ color: 0x475f79, metalness: 0.34, roughness: 0.55 });
  const night = matte(0x081228),
    blue = matte(0x1e354f),
    steel = matte(0x335579);
  const amber = matte(gold),
    aqua = matte(mint),
    neon = matte(violet);
  const cuboid = new T.BoxGeometry();
  function put(
    parent: T.Object3D,
    shape: T.BufferGeometry,
    m: T.Material,
    x: number,
    y: number,
    z: number,
  ) {
    const mesh = new T.Mesh(shape, m);
    parent.add(mesh);
    mesh.position.set(x, y, z);
    return mesh;
  }
  function ring(parent: T.Object3D, m: T.Material, r: number, t: number) {
    put(parent, new T.TorusGeometry(r, t, 8, 96), m, 0, 0, 0);
  }
  for (const [y, r, m] of [
    [-0.26, 2.8, blue],
    [-0.18, 1.28, alloy],
    [-0.12, 1.14, aqua],
    [-0.105, 1.1, night],
    [-0.09, 0.65, alloy],
    [-0.045, 0.54, amber],
    [-0.04, 0.51, blue],
  ] as const) {
    put(scene, new T.CylinderGeometry(r, r, 0.08, 72), m, 0, y, 0);
  }
  const dial = new T.Group();
  dial.position.set(0, 0.72, -0.55);
  scene.add(dial);
  ring(dial, steel, 0.93, 0.012);
  ring(dial, night, 0.85, 0.1);
  ring(dial, alloy, 0.79, 0.019);
  for (let i = 0; i < 96; i++) {
    const theta = (i * Math.PI) / 48;
    const c = i % 6 ? steel : i < 48 ? aqua : amber;
    const mark = put(dial, cuboid, c, 0.855 * Math.sin(theta), 0.855 * Math.cos(theta), 0.12);
    mark.scale.set(i % 6 ? 0.013 : 0.024, i % 6 ? 0.036 : 0.073, 0.014);
    mark.rotation.z = -theta;
  }
  const hub = new T.Group();
  scene.add(hub);
  ring(hub, neon, 0.084, 0.008);
  ring(hub, night, 0.095, 0.004);
  put(hub, new T.OctahedronGeometry(0.031), neon, 0, 0, 0);
  function terminal(side: number, lit: T.Material) {
    const bank = new T.Group();
    bank.position.set(side * 1.17, 0.49, -0.09);
    scene.add(bank);
    const shell = put(bank, cuboid, alloy, 0, -0.12, -0.1);
    shell.scale.set(0.21, 1.46, 0.17);
    const core = put(bank, cuboid, night, 0, 0, 0);
    core.scale.set(0.3, 1.36, 0.11);
    const bars = Array.from({ length: 15 }, (_, i) => {
      const bar = put(bank, cuboid, i < 1 ? lit : blue, 0, 0.065 * i - 0.45, 0.066);
      bar.scale.set(0.18, 0.042, 0.014);
      return bar;
    });
    for (const y of [-0.57, 0.58]) {
      put(bank, cuboid, lit, 0, y, 0.06).scale.set(0.26, 0.025, 0.017);
    }
    const cuff = new T.Group();
    put(cuff, new T.OctahedronGeometry(0.052), lit, 0, 0, 0);
    const flash = new T.Group();
    cuff.add(flash);
    ring(flash, lit, 0.071, 0.005);
    return {
      cuff,
      update(phase: number) {
        for (const [i, bar] of bars.entries())
          bar.material = i < Math.ceil(phase * bars.length) ? lit : blue;
        flash.scale.setScalar(1 + phase * 0.7);
        flash.rotation.y += 0.065;
      },
    };
  }
  return { hub, right: terminal(-1, amber), left: terminal(1, aqua) };
}
