// Cubemap faces use WebGL's +X -X +Y -Y +Z -Z order. Convert at a
// source revision boundary. Rust owns irradiance and reflection prefiltering.
import {
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearSRGBColorSpace,
  RGBAFormat,
  UnsignedByteType,
  EquirectangularReflectionMapping,
  CubeReflectionMapping,
  Raycaster,
  Vector3,
  Color,
} from './three.core.js';
const cache = new WeakMap();
function texture(data, width, height, type, space) {
  const map = new DataTexture(data, width, height, RGBAFormat, type);
  map.colorSpace = space;
  map.mapping = EquirectangularReflectionMapping;
  map.userData.tideProbe = true;
  map.needsUpdate = true;
  return map;
}
function facePixels(f, hdr) {
  const { width, height, data } = f;
  if (data) {
    if (
      data.length !== width * height * 4 ||
      !(hdr
        ? data instanceof Uint16Array
        : data instanceof Uint8Array || data instanceof Uint8ClampedArray)
    )
      throw Error('Expected packed RGBA8 or RGBA16F cube faces');
    return data;
  }
  if (hdr) throw Error('Expected linear RGBA16F cube data');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(f, 0, 0);
  return ctx.getImageData(0, 0, width, height).data;
}
export function panorama(cube) {
  if (!cube?.isCubeTexture) return cube;
  if (
    cube.mapping !== CubeReflectionMapping ||
    cube.isRenderTargetTexture ||
    cube.format !== RGBAFormat ||
    ![HalfFloatType, UnsignedByteType].includes(cube.type)
  )
    throw Error('Expected an RGBA8 or half-float reflection cube');
  const faces = Array.from(cube.images, (f) => (f?.isDataTexture ? f.image : f));
  if (faces.length !== 6 || !faces.every((f) => f?.width && f.height)) return null;
  const old = cache.get(cube);
  if (
    old?.version === cube.version &&
    old.flipY === cube.flipY &&
    old.map.type === cube.type &&
    old.map.colorSpace === cube.colorSpace &&
    faces.every((f, i) => f === old.faces[i] && old.versions[i] === cube.images[i].version)
  )
    return old.map;
  const side = faces[0].width;
  if (
    !Number.isSafeInteger(side) ||
    side <= 0 ||
    !faces.every((f) => f.width === side && f.height === side)
  )
    throw Error('Cubemap faces must be equally sized squares');
  const hdr = cube.type === HalfFloatType;
  const sources = faces.map((f) => facePixels(f, hdr));
  const w = Math.min(1024, side * 4),
    h = w / 2;
  const data = hdr ? new Uint16Array(w * h * 4) : new Uint8Array(w * h * 4);
  // File cubes in three use a left-handed horizontal axis. Raw row zero is T=0.
  const longitude = Array.from({ length: w }, (_, i) => {
    const a = ((i + 0.5) / w - 0.5) * Math.PI * 2;
    return [-Math.cos(a), Math.sin(a)];
  });
  let dest = 0;
  for (let j = 0; j < h; j++) {
    const y = Math.tan(((j + 0.5) / h - 0.5) * Math.PI),
      ay = Math.abs(y);
    for (let i = 0; i < w; i++) {
      const [x, z] = longitude[i],
        ax = Math.abs(x),
        az = Math.abs(z);
      let f, u, v;
      if (ax >= ay && ax >= az) {
        f = x > 0 ? 0 : 1;
        u = -z / x;
        v = -y / ax;
      } else if (ay >= az) {
        f = y > 0 ? 2 : 3;
        u = x / ay;
        v = z / y;
      } else {
        f = z > 0 ? 4 : 5;
        u = x / z;
        v = -y / az;
      }
      const row = Math.min(side - 1, Math.floor((1 + v) * 0.5 * side));
      const col = Math.min(side - 1, Math.floor((1 + u) * 0.5 * side));
      let src = ((cube.flipY ? side - 1 - row : row) * side + col) * 4;
      const pixels = sources[f];
      for (let c = 0; c < 4; c++) data[dest++] = pixels[src++];
    }
  }
  const map = texture(data, w, h, cube.type, cube.colorSpace);
  cache.set(cube, {
    map,
    version: cube.version,
    flipY: cube.flipY,
    faces,
    versions: cube.images.map((f) => f.version),
  });
  return map;
}

// A CPU approximation for static, untextured probe rooms. Do not flatten
// animated scenes or pretend to capture arbitrary ShaderMaterial effects.
function room(scene, near, far, origin) {
  scene.updateMatrixWorld();
  const lights = [],
    objects = [];
  scene.traverseVisible((o) => {
    if (o.isPointLight)
      lights.push({
        pos: o.getWorldPosition(new Vector3()),
        color: o.color,
        intensity: o.intensity,
        decay: o.decay,
      });
    else if (o.isMesh) {
      if (!o.material.color || o.material.map || o.isSkinnedMesh || o.isInstancedMesh)
        throw Error('Static probe capture requires solid mesh colors');
      objects.push(o);
    }
  });
  const width = 64,
    height = 32,
    data = new Uint16Array(width * height * 4);
  const ray = new Raycaster(origin, new Vector3(), near, far),
    dir = ray.ray.direction;
  const out = new Color(),
    tmp = new Color(),
    delta = new Vector3(),
    n = new Vector3();
  for (let j = 0; j < height; j++) {
    const y = Math.tan(((j + 0.5) / height - 0.5) * Math.PI);
    for (let i = 0; i < width; i++) {
      const a = ((i + 0.5) / width - 0.5) * Math.PI * 2;
      dir.set(Math.cos(a), y, Math.sin(a)).normalize();
      const [hit] = ray.intersectObjects(objects, false);
      out.set(0);
      if (hit) {
        const m = hit.object.material;
        if (m.isMeshBasicMaterial) out.copy(m.color);
        else {
          n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
          if (n.dot(dir) > 0) n.negate();
          for (const light of lights) {
            delta.subVectors(light.pos, hit.point);
            const d = delta.length();
            out.add(
              tmp
                .copy(light.color)
                .multiplyScalar(
                  (light.intensity * Math.max(0, delta.normalize().dot(n))) /
                    (Math.PI * Math.max(0.01, d ** light.decay)),
                ),
            );
          }
          out.multiply(m.color);
          if (m.emissive) out.add(tmp.copy(m.emissive).multiplyScalar(m.emissiveIntensity));
        }
      } else if (scene.background?.isColor) out.copy(scene.background);
      const offset = (j * width + i) * 4;
      data[offset] = DataUtils.toHalfFloat(out.r);
      data[offset + 1] = DataUtils.toHalfFloat(out.g);
      data[offset + 2] = DataUtils.toHalfFloat(out.b);
      data[offset + 3] = 0x3c00;
    }
  }
  return texture(data, width, height, HalfFloatType, LinearSRGBColorSpace);
}
function result(map) {
  if (!map?.isTexture) throw Error('PMREM requires a loaded environment');
  return {
    texture: map,
    width: map.image.width,
    height: map.image.height,
    dispose() {
      map.dispose();
    },
  };
}
export class PMREMGenerator {
  constructor(renderer) {
    this.renderer = renderer;
  }
  compileCubemapShader() {} // The renderer prefilters once on first use.
  compileEquirectangularShader() {}
  fromCubemap(cube) {
    if (!cube?.isCubeTexture) throw TypeError('Expected CubeTexture');
    return result(panorama(cube));
  }
  fromEquirectangular(map) {
    if (map?.mapping !== EquirectangularReflectionMapping)
      throw Error('Expected equirectangular reflection texture');
    const copy = map.clone();
    copy.userData.tideProbe = true;
    return result(copy);
  }
  fromScene(scene, sigma = 0, near = 0.1, far = 100, { position = new Vector3() } = {}) {
    if (sigma !== 0) throw Error('Probe capture blur is unsupported');
    const warnings = this.renderer.info.warnings;
    if (!warnings.some((w) => w.code === 'PROBE_ROOM'))
      warnings.push({
        code: 'PROBE_ROOM',
        objectId: scene.id,
        message: 'Static probe uses a low resolution diffuse and emissive approximation.',
      });
    return result(room(scene, near, far, position));
  }
  dispose() {}
}
