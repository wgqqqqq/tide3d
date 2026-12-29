import * as T from '@tide3d/three';

// Feathered additive quads give the point sources a thin mist halo. They
// face the observer and do not replace the physical lights on the masonry.
export function halos(scene: T.Scene) {
  const n = 64,
    bytes = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - 31.5, y - 31.5) / 31.5;
      const alpha = Math.pow(Math.max(0, 1 - d), 2.6);
      bytes.set([255, 255, 255, Math.round(alpha * 220)], (y * n + x) * 4);
    }
  const map = new T.DataTexture(bytes, n, n);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.colorSpace = T.SRGBColorSpace;
  map.needsUpdate = true;
  const geometry = new T.PlaneGeometry(1, 1);
  const make = (color: number) =>
    new T.MeshBasicMaterial({
      map,
      color,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: T.AdditiveBlending,
      toneMapped: false,
    });
  const warm = make(0xff9526),
    cool = make(0x24ffc7);
  const quads: T.Mesh[] = [];
  function halo(material: T.Material, x: number, y: number, z: number, size: number) {
    const plane = new T.Mesh(geometry, material);
    plane.position.set(x, y, z);
    plane.scale.setScalar(size);
    quads.push(plane);
    scene.add(plane);
  }
  halo(cool, 0, 4.44, -3, 6);
  for (const side of [-1, 1])
    for (let i = 0; i < 3; i++) {
      halo(warm, side * (2 + i * 0.19), 1.32 + i * 0.22, 7.52 - i * 4.25, 2.15);
    }
  return (time: number, camera: T.PerspectiveCamera, aperture: number) => {
    for (const plane of quads) plane.quaternion.copy(camera.quaternion);
    quads[0].position.y = 4.44 + 1.4 * aperture + Math.sin(time * 1.7) * 0.21;
    cool.opacity = 0.81 + 0.12 * Math.sin(2 * time);
  };
}
