import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

const sunlight = new T.Vector3(0.91, 0.27, -1).normalize();
export const lanternPosition = new T.Vector3(146.2, 23.8, -17);
export const seaLevel = -1.2;
const horizon = 700;
let skyPixels: Uint8Array | undefined;

// A fixed sunset permits baking the angular part of single scattering once.
// Rayleigh and forward Mie lobes share a reddened, low solar direction.
function sunsetMap() {
  const w = 768,
    h = 384;
  if (!skyPixels) {
    const pixels = new Uint8Array(w * h * 4);
    const g = 0.82;
    const cloud = (x: number, y: number) => {
      // Wind-stretched wisps. Integer azimuth frequencies close the seam.
      const a = x * ((Math.PI * 2) / w);
      const bank =
        Math.sin(11 * a + 3 * y) + 0.57 * Math.sin(29 * a - y) + 0.38 * Math.sin(57 * a - 6 * y);
      const relief = Math.sin(y * 55 + bank) * 0.6 + Math.sin(y * 122 + bank * 0.7) * 0.4;
      return Math.max(0, relief + 0.64 * bank - 0.61) * 0.15;
    };
    const phase = Array.from({ length: w }, (_, i) => {
      const phi = ((i + 0.5) * 2 * Math.PI) / w;
      return -Math.cos(phi) * sunlight.x + Math.sin(phi) * sunlight.z;
    });
    for (let j = 0; j < h; j++) {
      const theta = ((j + 0.5) / h - 0.5) * Math.PI;
      const up = Math.sin(theta),
        flat = Math.cos(theta);
      const airMass = 1 / Math.max(0.075, up + 0.08);
      const rim = Math.exp(-Math.abs(up) * 4.4);
      const ground = Math.min(1, Math.max(0, 1 + up * 5));
      const ray = [0.043, 0.094, 0.212].map((b) => 1 - Math.exp(-airMass * b));
      for (let i = 0; i < w; i++) {
        const mu = phase[i] * flat + sunlight.y * up;
        const molecular = 0.75 * (1 + mu * mu);
        const aerosol = (1 - g * g) / Math.pow(1 + g * g - 2 * g * mu, 1.5);
        const warm = 0.021 * aerosol;
        const haze = rim * (0.72 + 0.24 * mu);
        const vapor = up > 0 && up < 0.6 ? cloud(i, up) * (1 - up / 0.6) : 0;
        const index = (j * w + i) * 4;
        pixels[index] =
          255 * Math.min(1, 0.12 + ground * (ray[0] * molecular + haze + warm + vapor * 1.1));
        pixels[index + 1] =
          255 *
          Math.min(
            1,
            0.22 + ground * (ray[1] * molecular * 0.55 + 0.21 * haze + warm * 0.56 + vapor * 0.59),
          );
        pixels[index + 2] =
          255 *
          Math.min(
            1,
            0.38 + ground * (ray[2] * molecular * 0.48 - 0.16 * haze + warm * 0.26 + vapor * 0.29),
          );
        pixels[index + 3] = 255;
      }
    }
    skyPixels = pixels;
  }
  const map = new T.DataTexture(skyPixels, w, h);
  map.colorSpace = T.SRGBColorSpace;
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function mountSunset(level: Level, camera: T.PerspectiveCamera) {
  const sky = new T.Mesh(
    level.own(new T.SphereGeometry(horizon, 64, 40)),
    level.own(
      new T.MeshBasicMaterial({ map: level.own(sunsetMap()), side: T.BackSide, fog: false }),
    ),
  );
  sky.frustumCulled = false;
  const sun = new T.Mesh(
    level.own(new T.SphereGeometry(14, 36, 22)),
    level.own(new T.MeshBasicMaterial({ color: new T.Color().setRGB(4.6, 2.7, 1.2), fog: false })),
  );
  const ambient = new T.HemisphereLight(0xbad4ff, 0x6c7093, 1.65);
  const key = new T.DirectionalLight(0xffc489, 3.85);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, {
    left: -104,
    right: 104,
    top: 104,
    bottom: -104,
    near: 1,
    far: 440,
  });
  level.add(sky, sun, ambient, key, key.target);

  return {
    key,
    update(x: number, z: number) {
      sky.position.copy(camera.position);
      sun.position.copy(camera.position).addScaledVector(sunlight, horizon - 32);
      key.target.position.set(x, 0, z);
      key.position.copy(key.target.position).addScaledVector(sunlight, 220);
    },
  };
}
