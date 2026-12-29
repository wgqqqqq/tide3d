import * as T from '@tide3d/three';
import { Shift, route, pickup, drop } from './dispatch';

// Bake each moving model once. All robots share one chassis mesh, with a
// separate batch for independent warning lights and one for carried cartons.
class Model {
  private readonly vertices: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  part(g: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const tint = new T.Color(color);
    const { position: p, normal: n } = g.attributes;
    for (let i = 0; i < (g.index?.count ?? p.count); i++) {
      const j = g.index ? g.index.getX(i) : i;
      this.vertices.push(x + p.getX(j), y + p.getY(j), z + p.getZ(j));
      this.normals.push(n.getX(j), n.getY(j), n.getZ(j));
      this.colors.push(tint.r, tint.g, tint.b);
    }
    g.dispose();
  }
  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    this.part(new T.BoxGeometry(w, h, d), color, x, y, z);
  }
  hull(color: number, y: number, w: number, h: number, d: number) {
    const edge = new T.Shape();
    const a = w / 2 - 0.04,
      b = d / 2 - 0.04,
      r = 0.13;
    edge.moveTo(-a + r, -b);
    edge.lineTo(a - r, -b);
    edge.lineTo(a, -b + r);
    edge.lineTo(a, b - r);
    edge.lineTo(a - r, b);
    edge.lineTo(-a + r, b);
    edge.lineTo(-a, b - r);
    edge.lineTo(-a, -b + r);
    edge.closePath();
    const deck = new T.ExtrudeGeometry(edge, {
      depth: h - 0.08,
      bevelSegments: 1,
      bevelSize: 0.04,
      bevelThickness: 0.04,
    });
    this.part(deck.rotateX(-Math.PI / 2), color, 0, y + 0.04, 0);
  }
  bake() {
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(this.vertices, 3));
    geometry.setAttribute('normal', new T.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3));
    return geometry;
  }
}

function chassis() {
  const body = new Model(),
    ink = 0x102138,
    yellow = 0xff9a18;
  body.hull(ink, 0.09, 1.28, 0.25, 1.55);
  body.hull(yellow, 0.31, 1.34, 0.33, 1.59);
  body.hull(0xe6f5fc, 0.61, 1.3, 0.16, 1.52);
  body.hull(ink, 0.75, 1.07, 0.12, 1.1);
  body.part(new T.CylinderGeometry(0.45, 0.45, 0.055, 16), 0x537182, 0, 0.88, 0);
  body.part(new T.CylinderGeometry(0.34, 0.34, 0.035, 16), 0x172533, 0, 0.918, 0);
  for (const sign of [-1, 1]) {
    for (const end of [-1, 1]) {
      const wheel = (radius: number) =>
        new T.CylinderGeometry(radius, radius, 0.155, 10).rotateZ(Math.PI / 2);
      body.part(wheel(0.19), ink, sign * 0.59, 0.205, end * 0.43);
      body.part(wheel(0.09), 0x90b5c4, sign * 0.599, 0.205, end * 0.43);
    }
    body.box(ink, 0, 0.47, sign * 0.798, 0.96, 0.208, 0.036);
    body.box(0x263b50, sign * 0.67, 0.47, 0, 0.023, 0.135, 0.32);
    body.box(0xe1feff, 0, 0.771, sign * 0.645, 0.62, 0.025, 0.063);
  }
  body.box(yellow, 0, 0.943, 0, 0.32, 0.018, 0.092);
  body.box(yellow, 0, 0.943, 0, 0.092, 0.018, 0.32);
  return body.bake();
}

function cargo() {
  const m = new Model();
  m.box(0xe88037, 0, 0.41, 0, 1.02, 0.82, 1.04);
  m.box(0xffcf86, 0, 0.71, 0, 0.18, 0.24, 1.052);
  m.box(0xfff1d4, 0.275, 0.836, -0.17, 0.28, 0.02, 0.41);
  for (let i = 0; i < 4; i++) m.box(0x714936, 0.28, 0.849, -0.28 + i * 0.057, 0.18, 0.01, 0.023);
  return m.bake();
}

export function fleet(scene: T.Scene) {
  const painted = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.67 });
  const lamps = new Model();
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      lamps.box(0xffffff, j * 0.28, 0.48, i * 0.82, 0.23, 0.097, 0.025);
      lamps.box(0xffffff, i * 0.589, 0.78, j * 0.33, 0.055, 0.03, 0.31);
    }
  }
  const make = (g: T.BufferGeometry, material: T.Material) => {
    const mesh = new T.InstancedMesh(g, material, 100);
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = material === painted;
    scene.add(mesh);
    return mesh;
  };
  const base = make(chassis(), painted);
  const diodes = make(lamps.bake(), new T.MeshBasicMaterial());
  const crates = make(cargo(), painted);
  const cable = new T.MeshStandardMaterial({ color: 0x182636 });
  const brass = new T.MeshStandardMaterial({ color: 0xffb21d });
  const pistons = make(new T.BoxGeometry(), cable);
  const grips = make(new T.BoxGeometry(), brass);
  const normal = new T.Color(0x64fffc),
    brake = new T.Color(0xff2844);
  const transfer = new T.Object3D();
  const large = [base.geometry, diodes.geometry, crates.geometry];
  const mini = large.map((g) => g.clone().scale(0.45, 0.45, 0.45));
  return (shift: Shift) => {
    const { flow, scale } = shift;
    [base.geometry, diodes.geometry, crates.geometry] = shift.bulk ? mini : large;
    flow.sync(base, route);
    flow.sync(diodes, route);
    let count = 0,
      hands = 0;
    for (const a of flow.agents) {
      diodes.setColorAt(a.id, a.braking ? brake : normal);
      const from = shift.manifest.get(a.id);
      if (from === undefined) continue;
      const distance = a.s - from;
      const span = drop - pickup;
      // The two lane hoists work independently. The outer tray starts
      // above its lane, so simultaneous loads do not cross in mid-air.
      const progress = Math.min(1, Math.min(distance, span - distance) / (1.4 * scale));
      const lift = Math.max(0, Math.min(1, (0.7 - progress) * 2));
      const reach = Math.max(0, 1 - progress * 5);
      const x = a.x + ((a.x < 0 ? -2.45 : 1.1) - a.x) * reach;
      const height = 0.95 * scale + (2.43 - 0.95 * scale) * lift;
      const station = distance < span / 2 ? pickup : drop;
      const s = station + route.gap(a.s, station) * (1 - lift);
      const f = route.frame(s);
      transfer.position.copy(f.point(x, height));
      transfer.rotation.y = f.yaw;
      transfer.scale.setScalar(1);
      transfer.updateMatrix();
      crates.setMatrixAt(count++, transfer.matrix);
      if (progress < 1) {
        const head =
          height +
          scale * 0.91 +
          (Math.max(0, progress - 0.7) / 0.3) * (3.42 - height - scale * 0.91);
        const top = route.frame(station).point(x, 3.76);
        const p = f.point(x, head);
        transfer.position.copy(p);
        transfer.scale.set(0.55 * scale, 0.13, 0.6 * scale);
        transfer.updateMatrix();
        grips.setMatrixAt(hands, transfer.matrix);
        transfer.position.lerp(top, 0.5);
        transfer.scale.set(0.1, top.distanceTo(p), 0.1);
        transfer.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), top.sub(p).normalize());
        transfer.updateMatrix();
        pistons.setMatrixAt(hands++, transfer.matrix);
        transfer.rotation.set(0, 0, 0);
      }
    }
    pistons.count = grips.count = hands;
    grips.instanceMatrix.needsUpdate = pistons.instanceMatrix.needsUpdate = true;
    diodes.instanceColor!.needsUpdate = true;
    crates.count = count;
    crates.instanceMatrix.needsUpdate = true;
  };
}
