// One single-pass quality setting, compiled into all four arms. Keep the
// actual sky, luminaires, directional shadow, meshes and camera. A regular
// scrolling normal map and exponential haze need no renderer-specific pass.
import * as T from '@tide3d/three';
import { lanternPosition, mountSunset, seaLevel } from '../../../../examples/tide-harbor/sky.ts';
export { lanternPosition };

export function ocean(level, black) {
  const size = 128,
    bytes = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const s = (x * 2 * Math.PI) / size,
        t = (y * 2 * Math.PI) / size;
      bytes.set(
        [
          128 + 8 * Math.sin(3 * s + 5 * t),
          128 + 13 * Math.sin(9 * t - 2 * s) + 6 * Math.sin(14 * s + 23 * t),
          254,
          255,
        ],
        (y * size + x) * 4,
      );
    }
  const map = level.own(new T.DataTexture(bytes, size, size));
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.repeat.set(32, 32);
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  const mat =
    black ??
    level.own(
      new T.MeshStandardMaterial({
        color: 0x1b536c,
        roughness: 0.112,
        metalness: 0.38,
        normalMap: map,
      }),
    );
  const water = new T.Mesh(level.own(new T.PlaneGeometry(1200, 1200)), mat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = seaLevel;
  level.add(water);
  return (seconds) => map.offset.set(seconds * 0.011, seconds * 0.025);
}
export function dusk(level, scene, camera) {
  const sunset = mountSunset(level, camera);
  scene.fog = new T.FogExp2(0xc7948c, 0.003);
  const beam = new T.PointLight(0xffbc58, 500, 27);
  beam.position.copy(lanternPosition);
  level.add(beam);
  return {
    enabled: false,
    update: sunset.update,
    setBeam(lit) {
      beam.visible = lit;
    },
  };
}
