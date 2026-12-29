import * as T from '@tide3d/three';

export function harbor(scene: T.Scene) {
  scene.background = new T.Color(0xf69c92);
  const sun = new T.DirectionalLight(0xffe5c8, 3.4);
  sun.position.set(-6, 7, 3);
  scene.add(sun, new T.HemisphereLight(0xffeddd, 0x927cee, 1.8));
  const flat = (color: number) => new T.MeshBasicMaterial({ color });
  const box = new T.BoxGeometry();
  function part(shape: T.BufferGeometry, material: T.Material, x: number, y: number, z: number) {
    const obj = new T.Mesh(shape, material);
    obj.position.set(x, y, z);
    scene.add(obj);
    return obj;
  }
  const deep = flat(0x25234b),
    foam = flat(0xffdc9d),
    lilac = flat(0x675094),
    cloud = flat(0xffc8ae);
  part(box, flat(0x88588d), 0, -0.8, -18).scale.set(140, 0.2, 65);
  part(new T.CircleGeometry(4.5, 64), flat(0xffedac), -8.2, 4.9, -18);
  for (let i = 0; i < 18; i++) {
    const x = (i - 8.6) * 2.8;
    const h = 0.8 + (Math.sin(i * 13.7) + 1.3) * 1.75;
    part(
      new T.ConeGeometry(3.8, h, 5),
      i % 2 ? lilac : flat(0xb86c96),
      x,
      h / 2 - 0.7,
      -13 - (i % 3),
    );
    if (i % 3 === 0) part(box, cloud, x, 5 + (i % 4), -11).scale.set(5, 0.12, 0.3);
  }
  for (let i = 0; i < 120; i++) {
    const x = 11 * Math.sin(83 * i + 5),
      z = 7 - ((i * 53) % 121) / 6;
    part(box, x < -2 && x > -6 ? foam : lilac, x, -0.68, z).scale.set(
      0.3 + Math.abs(Math.sin(i)) * 1.4,
      0.025,
      0.055,
    );
  }
  const disk = (radius: number, y: number, m: T.Material) =>
    part(new T.CylinderGeometry(radius, radius, 0.18, 48), m, 0, y, 0);
  disk(4.1, -0.58, deep);
  disk(4, -0.4, lilac);
  disk(3.9, -0.28, foam);
  disk(3.8, -0.18, deep);
  disk(3.15, -0.1, flat(0x51497e));
  disk(1.9, 0, foam);
  disk(1.8, 0.045, deep);
  for (let i = 0; i < 32; i++) {
    const angle = (i * Math.PI) / 16;
    const bar = part(
      box,
      i % 4 ? lilac : foam,
      3.47 * Math.sin(angle),
      -0.07,
      3.47 * Math.cos(angle),
    );
    bar.scale.set(0.18, 0.08, 0.36);
    bar.rotation.y = angle;
  }
}
