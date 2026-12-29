import * as T from '@tide3d/three';

// A two-link sort arm swings between feed and return bins. Joint rotations
// keep the suction head level, including at the two ends of the stroke.
export function sorter(scene: T.Scene) {
  const box = new T.BoxGeometry(),
    round = new T.CylinderGeometry(0.5, 0.5, 1, 16);
  const ink = new T.MeshStandardMaterial({ color: 0x203247 });
  const body = new T.MeshStandardMaterial({ color: 0xff8619 });
  const parcel = new T.MeshStandardMaterial({ color: 0xe5a761 });
  const light = new T.MeshBasicMaterial({ color: 0x82ffed });
  function part(
    parent: T.Object3D,
    shape: T.BufferGeometry,
    paint: T.Material,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    const mesh = new T.Mesh(shape, paint);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  const platform = new T.Group();
  platform.position.set(0, 0, 1.8);
  scene.add(platform);
  part(platform, round, ink, 0, 0.15, 0, 1.8, 0.3, 1.8);
  part(platform, round, body, 0, 0.54, 0, 1.34, 0.5, 1.34);
  part(platform, round, light, 0, 0.83, 0, 1.19, 0.095, 1.19);
  part(platform, round, ink, 0, 1, 0, 1.23, 0.25, 1.23);
  for (const i of [-1, 1]) {
    part(platform, box, ink, i * 2.5, 0.33, 0.97, 1.8, 0.66, 1.85);
    part(platform, box, body, i * 2.5, 0.69, 0.97, 1.86, 0.13, 1.91);
    part(platform, box, ink, i * 2.5, 0.76, 0.97, 1.52, 0.08, 1.6);
    part(platform, box, light, i * 2.5, 0.44, 1.91, 0.59, 0.12, 0.04);
  }
  const swivel = new T.Group();
  swivel.position.y = 1.11;
  platform.add(swivel);
  function link(parent: T.Group, x: number, length: number) {
    const arm = new T.Group();
    arm.position.x = x;
    parent.add(arm);
    const axle = (color: T.Material, size: number, width: number) => {
      part(arm, round, color, 0, 0, 0, size, width, size).rotation.x = Math.PI / 2;
    };
    axle(ink, 0.65, 0.69);
    axle(body, 0.44, 0.74);
    axle(ink, 0.26, 0.78);
    if (length) {
      part(arm, box, body, length / 2, 0, 0, length, 0.46, 0.53);
      part(arm, box, ink, length / 2, 0.25, 0, length * 0.83, 0.13, 0.22);
    }
    return arm;
  }
  const lower = link(swivel, 0, 1.72),
    upper = link(lower, 1.72, 1.65),
    wrist = link(upper, 1.65, 0);
  part(wrist, round, ink, 0, -0.32, 0, 0.53, 0.19, 0.53);
  part(wrist, box, parcel, 0, -0.79, 0, 0.89, 0.75, 0.89);
  part(wrist, box, body, 0, -0.52, 0, 0.19, 0.225, 0.91);
  return (tick: number) => {
    const phase = (tick / 123 + 0.13) * Math.PI;
    const lift = Math.sin(phase) ** 2;
    swivel.rotation.y = -Math.PI / 2 + 1.2 * Math.cos(phase);
    lower.rotation.z = 0.89 + lift * 0.55;
    upper.rotation.z = -1.2 + lift * 0.07;
    wrist.rotation.z = -upper.rotation.z - lower.rotation.z;
  };
}
