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
  CubeRefractionMapping,
  Vector3,
} from './three.core.js';
import { CubeCamera, WebGLCubeRenderTarget } from './cube-camera.js';
const cache = new WeakMap();
// Keep the exact linear source planes next to the display panorama. A
// snapshot must not read later edits of the input faces.
const cubeMaps = new WeakMap();
export function probeCube(map) {
  const source = cubeMaps.get(map);
  if (source && source.version === map.source.version && source.image === map.image && !map.flipY)
    return source;
}
function keepFaces(map, side, sources, flipX, flipY) {
  const Type = map.type === HalfFloatType ? Uint16Array : Uint8Array;
  const data = new Type(6 * side * side * 4);
  for (let f = 0; f < 6; f++) {
    const src = sources[flipX && f < 2 ? 1 - f : f];
    let offset = f * side * side * 4;
    if (!flipX && !flipY) {
      data.set(src, offset);
      continue;
    }
    for (let j = 0; j < side; j++) {
      const row = (flipY ? side - 1 - j : j) * side;
      for (let i = 0; i < side; i++) {
        const base = (row + (flipX ? side - 1 - i : i)) * 4;
        for (let c = 0; c < 4; c++) data[offset++] = src[base + c];
      }
    }
  }
  cubeMaps.set(map, {
    side,
    revision: Symbol(),
    bytes: new Uint8Array(data.buffer),
    sigma: 0,
    version: map.source.version,
    image: map.image,
  });
}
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
    (cube.mapping !== CubeReflectionMapping && cube.mapping !== CubeRefractionMapping) ||
    (cube.isRenderTargetTexture && !cube.isDynamicProbeTexture) ||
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
    return [(cube.isRenderTargetTexture ? 1 : -1) * Math.cos(a), Math.sin(a)];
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
  if (side <= 512) keepFaces(map, side, sources, !cube.isRenderTargetTexture, cube.flipY);
  cache.set(cube, {
    map,
    version: cube.version,
    flipY: cube.flipY,
    faces,
    versions: cube.images.map((f) => f.version),
  });
  return map;
}

// Use the same depth-tested capture as a dynamic reflection. HDR panels
// retain their full radiance until the GPU integrates their solid angle.
function room(renderer, scene, near, far, origin, sigma) {
  scene.traverseVisible((object) => {
    if (
      object.isMesh &&
      (!object.material.color ||
        object.material.isShaderMaterial ||
        object.material.transparent ||
        object.isSkinnedMesh)
    )
      throw Error('Static probe capture requires opaque, non-skinned meshes');
  });
  const target = new WebGLCubeRenderTarget(256, { type: HalfFloatType });
  const camera = new CubeCamera(near, far, target);
  camera.position.copy(origin);
  try {
    camera.update(renderer, scene);
    const map = panorama(target.texture);
    probeCube(map).sigma = sigma;
    return map;
  } finally {
    target.dispose();
  }
}
function finishProbe(data, width, height, sigma) {
  if (sigma) {
    // Separable angular Gaussian on the low resolution linear radiance map.
    // Longitude wraps at the seam. Clamp latitude at the poles.
    const radius = Math.min(height, Math.ceil((sigma * height * 3) / Math.PI));
    const weights = Array.from({ length: radius + 1 }, (_, k) =>
      Math.exp(-0.5 * ((k * Math.PI) / (height * sigma)) ** 2),
    );
    const tmp = new Uint16Array(data.length);
    for (const horizontal of [true, false]) {
      const src = horizontal ? data : tmp,
        dst = horizontal ? tmp : data;
      for (let j = 0; j < height; j++)
        for (let i = 0; i < width; i++) {
          const index = 4 * (j * width + i);
          for (let c = 0; c < 3; c++) {
            let total = 0,
              sum = 0;
            for (let k = -radius; k <= radius; k++) {
              const y = horizontal ? j : Math.min(height - 1, Math.max(0, j + k));
              const x = horizontal ? (i + k + width) % width : i;
              const w = weights[Math.abs(k)];
              total += w * DataUtils.fromHalfFloat(src[4 * (y * width + x) + c]);
              sum += w;
            }
            dst[index + c] = DataUtils.toHalfFloat(total / sum);
          }
          dst[index + 3] = 0x3c00;
        }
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
    if (!Number.isFinite(sigma) || sigma < 0)
      throw RangeError('Expected finite nonnegative probe sigma');
    if (scene?.isSky && scene.tidePanorama) {
      // Keep probe snapshots independent of future sky edits and disposal.
      const { data, width, height } = scene.tidePanorama().image;
      return result(finishProbe(data.slice(), width, height, sigma));
    }
    const warnings = this.renderer.info.warnings;
    if (!warnings.some((w) => w.code === 'PROBE_ROOM'))
      warnings.push({
        code: 'PROBE_ROOM',
        objectId: scene.id,
        message: 'Static HDR probe approximates direct diffuse and emissive light without shadows.',
      });
    return result(room(this.renderer, scene, near, far, position, sigma));
  }
  dispose() {}
}
