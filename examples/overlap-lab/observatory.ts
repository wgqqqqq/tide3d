import * as T from '@tide3d/three';

export function observatory(root: T.Group) {
  const sun = new T.DirectionalLight(0xffe1be, 2.3);
  sun.position.set(-4, 8, 3);
  const rim = new T.PointLight(0x91ccff, 70);
  rim.position.set(3, 6, -4);
  root.add(sun, rim, new T.HemisphereLight(0xc0dbff, 0x8797c3, 1.35));
  const hull = (color: number) =>
    new T.MeshStandardMaterial({ color, metalness: 0.26, roughness: 0.54 });
  const lamp = (color: number) => new T.MeshBasicMaterial({ color });
  const steel = hull(0x52678a),
    navy = hull(0x1b2944),
    dark = hull(0x10172c);
  const pale = lamp(0x779dda),
    dim = lamp(0x2e4b72),
    white = lamp(0xddefff);
  const unit = new T.BoxGeometry();
  function mesh(parent: T.Object3D, shape: T.BufferGeometry, material: T.Material, y: number) {
    const node = new T.Mesh(shape, material);
    parent.add(node);
    node.position.y = y;
    return node;
  }
  function ring(parent: T.Object3D, material: T.Material, r: number, y: number, w: number) {
    const loop = mesh(parent, new T.TorusGeometry(r, w, 6, 100), material, y);
    loop.rotation.x = Math.PI / 2;
    return loop;
  }
  function disc(r: number, y: number, height: number, material: T.Material) {
    mesh(root, new T.CylinderGeometry(r, r, height, 96), material, y);
  }

  // A chart of stars under a floating, calibrated turntable.
  mesh(root, unit, lamp(0x080f24), -5).scale.set(90, 0.1, 90);
  const star = new T.SphereGeometry(0.025, 6, 4);
  for (let i = 0; i < 250; i++) {
    const dot = mesh(root, star, [pale, dim, white][i % 3], -4.65);
    dot.position.x = ((i * 137.15) % 42) - 21;
    dot.position.z = ((i * i * 1.382) % 36) - 24;
    dot.scale.setScalar(0.5 + (i % 6) * 0.19);
  }
  disc(6.3, -0.47, 0.77, dark);
  disc(6.17, -0.12, 0.2, navy);
  ring(root, pale, 6.29, -0.56, 0.027);
  for (const r of [1.5, 3.15, 5.25, 5.62, 6.06]) ring(root, dim, r, 0.007, 0.012);
  for (let i = 0; i < 96; i++) {
    const a = (i * Math.PI) / 48;
    const major = i % 8 === 0;
    const mark = mesh(root, unit, major ? white : pale, 0.015);
    mark.position.set(Math.sin(a) * 5.84, 0.015, Math.cos(a) * 5.84);
    mark.rotation.y = a;
    mark.scale.set(major ? 0.072 : 0.028, 0.02, major ? 0.36 : 0.13);
  }

  const center = new T.Vector3(0, 0.8, 0);
  const ink = lamp(0xddefff);
  const field = ring(root, ink, 1, center.y, 0.01);
  const pulse = ring(root, ink, 1, 0.045, 0.007);
  disc(1.14, 0.08, 0.16, steel);
  disc(0.94, 0.2, 0.12, dark);
  ring(root, ink, 0.98, 0.27, 0.034);
  const core = mesh(root, new T.OctahedronGeometry(0.58), hull(0xb6ddff), center.y);
  const halo = ring(root, ink, 0.77, center.y, 0.045);
  return {
    center,
    scan(radius: number, color: number, tick: number) {
      ink.color.setHex(color);
      field.scale.setScalar(radius);
      pulse.scale.setScalar(0.85 + (radius - 0.85) * ((tick % 100) / 100));
      core.rotation.y = tick * 0.015;
      halo.rotation.set(1.02, 0, tick * 0.013, 'ZXY');
    },
    receiver([w, h, d]: [number, number, number], color: number) {
      const node = new T.Group();
      root.add(node);
      const trim = lamp(color);
      const face = mesh(node, unit, steel, 0);
      face.scale.set(w, h, d);
      const cap = mesh(node, unit, dark, h / 2 + 0.014);
      cap.scale.set(w * 0.95, 0.04, d * 0.95);
      const cells = w > 1 ? 8 : 2;
      for (let i = 0; i < cells; i++) {
        const band = mesh(node, unit, trim, h / 2 + 0.05);
        band.scale.set((0.75 * w) / cells, 0.04, d * 0.7);
        band.position.x = ((i + 0.5) / cells - 0.5) * w * 0.93;
      }
      const foot = mesh(node, unit, dark, -h / 2 + 0.09);
      foot.scale.set(w + 0.18, 0.18, d + 0.18);
      const stripe = mesh(node, unit, trim, -0.48);
      stripe.scale.set(w + 0.04, 0.065, d + 0.04);
      const shell = hull(color);
      const signal = mesh(node, new T.OctahedronGeometry(0.19), white, h / 2 + 0.46);
      return {
        node,
        show(active: boolean) {
          face.material = active ? shell : navy;
          signal.visible = active;
          trim.color.setHex(color).multiplyScalar(active ? 1 : 0.37);
        },
      };
    },
  };
}
