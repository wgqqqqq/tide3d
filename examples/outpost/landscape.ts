import * as T from '@tide3d/three';
import { ProceduralWorld } from '@tide3d/engine';

// A terraced copper canyon, with an ore mine, a battery tower and an upland
// detour. Only the view lives here. The game owns the routes and the ledger.
export function landscape(scene: T.Scene) {
  const root = new T.Group();
  const world = new ProceduralWorld(root, { seed: 4207 });
  const oldSky = scene.background,
    oldFog = scene.fog;
  const sky = new T.Color(0x82bde0);
  const fog = new T.FogExp2(0xffd3a2, 0.023);
  const sun = new T.DirectionalLight(0xffdeaa, 3.2);
  sun.position.set(-7, 10, 6);
  scene.background = sky;
  scene.fog = fog;
  scene.add(root);
  root.add(sun, new T.HemisphereLight(0xfff2d4, 0x8e79a7, 1.14));

  world.terrain({
    center: [0, -1.8, 0],
    size: [160, 160],
    height: 1.6,
    colors: [0x984c3e, 0xeb9b57],
    segments: 52,
  });
  for (const [x, z] of [
    [-15, -3],
    [7, -13],
    [-4, 11],
  ]) {
    const slope = world.terrain({
      center: [x, -1.38, z],
      size: [19, 14],
      height: 5.9,
      island: true,
      colors: [0x9c473d, 0xffbc71],
    });
    world.grove(slope, {
      count: 52,
      minimumY: -0.5,
      style: 'cactus',
      height: 1.24,
      color: 0x396555,
    });
  }
  const strip = world.terrain({
    center: [-9, -0.8, -18],
    size: [21, 9],
    height: 1,
    colors: [0x8b4a41, 0xd17b4d],
  });
  world.district(strip, { rows: 3, columns: 8, height: 4.8, color: 0xab5946, light: 0xffb95a });
  const dust = world.weather({
    type: 'dust',
    center: [1, -0.6, 1],
    size: [40, 12, 24],
    count: 830,
  });

  const box = new T.BoxGeometry(),
    drum = new T.CylinderGeometry(0.5, 0.5, 1, 12);
  const rock = new T.CylinderGeometry(0.44, 0.57, 1, 8),
    rib = new T.CylinderGeometry(0.52, 0.5, 1, 8);
  const panel = new T.MeshStandardMaterial({ color: 0xf3e1bf, roughness: 0.56, metalness: 0.28 });
  const iron = new T.MeshStandardMaterial({ color: 0x273047, roughness: 0.61, metalness: 0.39 });
  const rust = new T.MeshStandardMaterial({ color: 0xe95a23 });
  const sand = new T.MeshStandardMaterial({ color: 0xbf6142 });
  const slate = new T.MeshStandardMaterial({ color: 0x91423b });
  const lip = new T.MeshStandardMaterial({ color: 0xf49754 });
  const trace = new T.MeshBasicMaterial({ color: new T.Color(0x53fcff).multiplyScalar(3) });
  const line = new T.MeshBasicMaterial();
  const status = new T.MeshBasicMaterial();
  const amber = new T.MeshBasicMaterial({ color: new T.Color(0xff8d13).multiplyScalar(4) });
  const shade = new T.MeshBasicMaterial({
    color: 0x60243b,
    transparent: true,
    depthWrite: false,
    opacity: 0.44,
  });
  function put(
    m: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    g: T.BufferGeometry = box,
  ) {
    const part = new T.Mesh(g, m);
    part.position.set(x, y, z);
    part.scale.set(w, h, d);
    root.add(part);
    return part;
  }
  // Stratified rim. The front remains open towards the fixed viewing position.
  for (let i = 0; i < 28; i++) {
    const angle = 2.04 + i * 0.134,
      radius = 26 + 5 * Math.sin(i * 6.72),
      x = radius * Math.cos(angle),
      z = radius * Math.sin(angle),
      h = 7 + 5 * Math.sin(i * 3.76) + 2 * Math.cos(i * 10.4);
    put(slate, x, h * 0.25 - 1.1, z, 10, h * 0.55 + 1.6, 8, rock);
    put(sand, x, h * 0.67, z, 8.4, h * 0.52, 6.8, rock);
    put(lip, x, h * 0.935, z, 7.8, 0.35, 6.35, rib);
    put(sand, x, h + 0.22, z, 7.1, h * 0.14, 5.9, rock);
  }

  // Layered platform and sunken freight channel.
  put(iron, 0, -0.77, 0, 21, 1.44, 11.5);
  put(rust, 0, -0.27, 0, 21.12, 0.12, 11.6);
  put(panel, 0, -0.04, 0, 20.3, 0.08, 11.1);
  for (let i = -10; i <= 10; i++) put(iron, i, 0.005, 0, 0.026, 0.01, 11);
  for (let i = -5; i <= 5; i++) put(iron, 0, 0.007, i, 20.25, 0.01, 0.025);
  for (const end of [-1, 1]) {
    put(iron, 9.9 * end, 0.22, 0, 0.29, 0.45, 11.2);
    for (let j = -5; j <= 5; j += 2) put(amber, end * 9.9, 0.49, j, 0.22, 0.08, 0.8);
    put(shade, end * 6 + 0.7, 0.026, -0.67, 7.1, 0.016, 6.5, drum);
    put(iron, end * 6, 0.23, -0.45, 6, 0.4, 6.5, drum);
    put(rust, end * 6, 0.51, -0.45, 5.6, 0.17, 6.1, drum);
  }
  for (const side of [-1, 1]) {
    put(iron, 0, 0.45, side * 0.62, 10, 0.43, 0.24);
    put(line, 0, 0.72, side * 0.62, 10, 0.1, 0.13);
  }
  for (let j = -13; j <= 13; j++) put(iron, 0.34 * j, 0.32, 0, 0.15, 0.18, 1.35);
  // Mine headframe, diagonal braces and the luminous hoist wheel.
  for (const x of [-7.25, -5.1])
    for (const z of [-1.5, 0.65]) {
      put(iron, x, 2.84, z, 0.33, 4.84, 0.33);
      put(rust, x, 4.81, z, 0.48, 0.51, 0.48);
      put(panel, x, 2.82, z, 0.35, 0.4, 0.35);
    }
  for (const z of [-1.52, 0.66])
    for (const k of [-1, 1]) {
      put(rust, -6.15, 2.84, z, 0.16, 4.97, 0.19).rotation.z = k * 0.445;
    }
  put(iron, -6.15, 5.31, -0.4, 3.65, 0.42, 3.45);
  put(amber, -6.15, 5.16, 1.34, 3.63, 0.13, 0.1);
  put(rust, -6.15, 6.28, -0.4, 2.3, 1.34, 2.3, drum).rotation.x = Math.PI / 2;
  put(iron, -6.15, 6.28, 0.31, 1.85, 0.14, 1.85, drum).rotation.x = Math.PI / 2;
  const wheel = new T.Mesh(new T.TorusGeometry(0.75, 0.09, 6, 24), amber);
  wheel.position.set(-6.15, 6.28, 0.43);
  root.add(wheel);
  const arm = put(panel, -6.15, 6.28, 0.45, 0.12, 1.34, 0.12);
  // Storage cells and their charging rings.
  for (const [x, z, h] of [
    [5.7, -1.35, 5.6],
    [7.4, 0.5, 3.8],
    [4.9, 0.74, 2.75],
  ]) {
    put(iron, x, h * 0.5 + 0.56, z, 1.9, h, 1.9, drum);
    for (let i = 0; i < 3; i++) {
      put(panel, x, (h * (i + 0.45)) / 3 + 0.6, z, 2.01, h * 0.25, 2.01, drum);
      put(status, x, (h * (i + 0.9)) / 3 + 0.6, z, 2.02, 0.115, 2.02, drum);
    }
    put(iron, x, h + 0.64, z, 2.08, 0.24, 2.08, drum);
    put(status, x, h + 0.78, z, 1.4, 0.1, 1.4, drum);
    put(rust, x, h + 0.95, z, 0.7, 0.28, 0.7, drum);
  }
  for (let i = 0; i < 6; i++) {
    put(iron, -8 + i * 2.02, 0.47, -4.23, 0.14, 0.85, 0.14);
    put(iron, -8 + i * 2.02, 0.96, -4.23, 1.92, 0.13, 1.67).rotation.x = 0.33;
    for (let j = 0; j < 4; j++)
      put(trace, -8.69 + i * 2.02 + j * 0.46, 1.04, -4.22, 0.025, 0.02, 1.58).rotation.x = 0.33;
  }
  // A low alternate rail with independent routing signals.
  const alternate = new T.MeshBasicMaterial();
  put(iron, 0, 0.64, 3.9, 12, 0.38, 0.61);
  put(alternate, 0, 0.855, 3.9, 12, 0.06, 0.17);
  for (const p of [-6, 6]) {
    put(iron, p, 0.64, 3, 0.62, 0.38, 1.78);
    put(alternate, p, 0.855, 3, 0.17, 0.06, 1.85);
  }
  for (let i = -5; i <= 5; i += 2) put(iron, i, 0.25, 3.9, 0.27, 0.5, 0.46);
  const cargo = put(rust, 0, 1.24, 0, 1.4, 0.86, 0.94);
  const band = put(trace, 0, 1.24, 0, 0.13, 0.89, 0.97);
  return {
    update(
      tick: number,
      blocked: boolean,
      hired: boolean,
      stalled: boolean,
      shipment: { progress: number; alternate: boolean } | null = null,
    ) {
      const t = tick / 60,
        bypass = (blocked && hired) || shipment?.alternate === true;
      dust.update(tick, blocked);
      fog.color.setHex(blocked ? 0xf49345 : 0xffd3a2);
      fog.density = blocked ? 0.043 : 0.023;
      sky.setHex(blocked ? 0xce6737 : 0x82bde0);
      sun.intensity = blocked ? 1.7 : 3.2;
      line.color.setHex(blocked ? 0xff2347 : 0x22f9ff).multiplyScalar(3);
      alternate.color.setHex(bypass ? 0x63ffb1 : 0x354558).multiplyScalar(bypass ? 3 : 1);
      status.color
        .setHex(stalled ? 0xff2945 : 0x29ffcf)
        .multiplyScalar(stalled ? 2 + Math.sin(t * 4) : 3);
      arm.rotation.z = stalled ? 0 : -t * 2;
      cargo.visible = band.visible = !!shipment;
      if (shipment) {
        // An order keeps the route selected at departure, even after weather changes.
        const u = T.MathUtils.clamp(shipment.progress, 0, 1);
        if (shipment.alternate) {
          const distance = 15.6 * u;
          cargo.position.set(
            T.MathUtils.clamp(distance - 7.8, -6, 6),
            1.3,
            2.1 + Math.min(distance, 1.8, 15.6 - distance),
          );
        } else cargo.position.set((u - 0.5) * 8, 1.18, 0);
        band.position.copy(cargo.position);
      }
    },
    dispose() {
      scene.remove(root);
      world.dispose();
      for (const g of [box, drum, rock, rib, wheel.geometry]) g.dispose();
      for (const m of [
        panel,
        iron,
        rust,
        sand,
        slate,
        lip,
        trace,
        line,
        status,
        amber,
        alternate,
        shade,
      ])
        m.dispose();
      sun.dispose();
      scene.background = oldSky;
      scene.fog = oldFog;
    },
  };
}
