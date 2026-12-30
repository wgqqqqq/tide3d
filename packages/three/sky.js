// Keep the application scene and the linear IBL source intact. This draw-only
// proxy uses the regular RGBA8 texture path, with display conversion cached
// separately from the renderer's illumination probe.
import { panorama } from './probes.js';
import {
  LinearToneMapping,
  NeutralToneMapping,
  ReinhardToneMapping,
  BackSide,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  NoColorSpace,
  PlaneGeometry,
  RepeatWrapping,
  RGBAFormat,
  SphereGeometry,
  SRGBColorSpace,
  UnsignedByteType,
  UVMapping,
} from './three.core.js';

const cache = new WeakMap();
const screens = new WeakMap();
const cubeSkies = new WeakMap();
const atmospheres = new WeakMap();
let half;
function fail(reason) {
  throw Error('TIDE_SKY_UNSUPPORTED: ' + reason);
}

// Fit and color matrices from three.js r188 tonemapping_pars_fragment
// (MIT, Copyright three.js authors). The WebGL exposure convention is 1/0.6.
function fit(x) {
  return (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081);
}
function code(x) {
  if (x <= 0) return 0;
  if (x >= 1) return 255;
  return Math.round(255 * (x < 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055));
}
function convert(map, exposure, intensity, tone) {
  const { width: w, height: h, data } = map.image;
  const hdr = map.type === HalfFloatType,
    srgb = map.colorSpace === SRGBColorSpace;
  if (hdr && !half) {
    half = new Float32Array(65536);
    for (let i = 0; i < half.length; i++) half[i] = DataUtils.fromHalfFloat(i);
  }
  // Keep a 2K panorama at its source resolution. Picking every second texel
  // shifted high-contrast edges by half a texel and aliased small highlights.
  const scale = Math.min(1, 2048 / Math.max(w, 2 * h));
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  const out = new Uint8Array(width * height * 4);
  let source = data;
  if (!source) {
    const canvas = globalThis.document?.createElement?.('canvas');
    if (!canvas) fail('expected CPU-readable panorama pixels');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) fail('expected CPU-readable panorama pixels');
    ctx.drawImage(map.image, 0, 0, w, h);
    source = ctx.getImageData(0, 0, w, h).data;
  }
  if (
    source.length !== w * h * 4 ||
    (hdr
      ? !(source instanceof Uint16Array)
      : !(source instanceof Uint8Array || source instanceof Uint8ClampedArray))
  )
    fail('invalid RGBA panorama pixels');
  // sRGB backgrounds bypass the WebGL tone mapper. Intensity stays linear.
  const mapped = !srgb && exposure !== null;
  const neutral = mapped && tone === NeutralToneMapping;
  const aces = mapped && !neutral && tone !== LinearToneMapping && tone !== ReinhardToneMapping;
  const multiplier = intensity * (mapped ? exposure / (aces ? 0.6 : 1) : 1);
  let table = half;
  if (!hdr) {
    table = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      table[i] = !srgb ? x : x < 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }
  }
  let p = 0;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(((y + 0.5) * h) / height) * w;
    for (let x = 0; x < width; x++) {
      const i = 4 * (row + Math.floor(((x + 0.5) * w) / width));
      let r = table[source[i]] * multiplier,
        g = table[source[i + 1]] * multiplier,
        b = table[source[i + 2]] * multiplier;
      if (!Number.isFinite(r + g + b)) fail('non-finite panorama radiance');
      if (neutral) {
        // Same Khronos PBR Neutral curve as the linear sky fragment path.
        const x = Math.max(0, Math.min(r, g, b));
        const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
        r = Math.max(r, 0) - offset;
        g = Math.max(g, 0) - offset;
        b = Math.max(b, 0) - offset;
        const peak = Math.max(r, g, b);
        if (peak >= 0.76) {
          const q = 1 - 0.0576 / (peak - 0.52);
          const weight = 1 / (1 + 0.15 * (peak - q));
          r = q + (r * (q / peak) - q) * weight;
          g = q + (g * (q / peak) - q) * weight;
          b = q + (b * (q / peak) - q) * weight;
        }
      } else if (mapped && tone === ReinhardToneMapping) {
        r /= 1 + r;
        g /= 1 + g;
        b /= 1 + b;
      } else if (aces) {
        const a = fit(0.59719 * r + 0.35458 * g + 0.04823 * b);
        const c = fit(0.076 * r + 0.90834 * g + 0.01566 * b);
        const d = fit(0.0284 * r + 0.13383 * g + 0.83777 * b);
        r = 1.60475 * a - 0.53108 * c - 0.07367 * d;
        g = -0.10208 * a + 1.10813 * c - 0.00605 * d;
        b = -0.00327 * a - 0.07276 * c + 1.07602 * d;
      }
      out[p++] = code(r);
      out[p++] = code(g);
      out[p++] = code(b);
      out[p++] = 255;
    }
  }
  return { width, height, data: out };
}

function sphere() {
  const geometry = new SphereGeometry(1, 64, 32);
  const uv = geometry.attributes.uv;
  // SphereGeometry uses (-cos(phi),sin(phi)) for XZ. atan2(z,x)
  // therefore runs from +pi to -pi. Latitude already matches asin(y).
  for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
  const map = new DataTexture();
  map.colorSpace = SRGBColorSpace;
  map.minFilter = map.magFilter = LinearFilter;
  map.wrapS = RepeatWrapping;
  const material = new MeshBasicMaterial({
    map,
    side: BackSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = -Infinity;
  return mesh;
}

// UV backgrounds use the source texture directly, including its sampler,
// affine UV transform, flipY and revisions. Only update the draw transform
// when the camera changes. Nothing is added to either public scene graph.
function screen(scene, camera, map) {
  const intensity = scene.backgroundIntensity ?? 1;
  if (
    !(camera?.isPerspectiveCamera || camera?.isOrthographicCamera) ||
    map.type !== UnsignedByteType ||
    map.format !== RGBAFormat ||
    map.channel !== 0 ||
    map.isCompressedTexture ||
    map.isVideoTexture ||
    map.isRenderTargetTexture ||
    map.isDataArrayTexture ||
    map.isData3DTexture ||
    ![NoColorSpace, LinearSRGBColorSpace, SRGBColorSpace].includes(map.colorSpace) ||
    !Number.isFinite(intensity) ||
    intensity < 0
  )
    fail(
      'expected a UV0 RGBA8 background, nonnegative intensity and a perspective or orthographic camera',
    );
  if (!map.image?.width || !map.image.height || (map.isDataTexture && !map.image.data)) return null;
  return screenPlane(scene, camera, map, intensity);
}

// Inline output processing applies to a solid scene color too. A far-plane
// draw gives it the same linear-light processing as the lit geometry.
function screenPlane(scene, camera, map, intensity, solid) {
  let mesh = screens.get(scene);
  if (!mesh) {
    mesh = new Mesh(
      new PlaneGeometry(2, 2),
      new MeshBasicMaterial({
        depthWrite: false,
        fog: false,
      }),
    );
    mesh.frustumCulled = false;
    screens.set(scene, mesh);
  }
  mesh.material.map = map;
  if (solid) mesh.material.color.copy(solid);
  else mesh.material.color.setScalar(intensity);
  mesh.material.toneMapped = map?.colorSpace !== SRGBColorSpace;

  // Invert the projected XY rectangle at a finite view depth, including
  // asymmetric frusta, zoom and view offsets. The sky shader writes z=w.
  const p = camera.projectionMatrix.elements;
  const z = -Math.min(camera.far, Math.max(camera.near, 1));
  const w = z * p[11] + p[15];
  mesh.matrix.makeScale(w / p[0], w / p[5], 1);
  mesh.matrix.setPosition(-(z * p[8] + p[12]) / p[0], -(z * p[9] + p[13]) / p[5], z);
  mesh.matrixWorld.copy(camera.matrixWorldInverse).invert().multiply(mesh.matrix);
  return mesh;
}

function proceduralDome(scene, camera, rotate) {
  let mesh = atmospheres.get(scene);
  if (!mesh) {
    mesh = sphere();
    mesh.material.map = null;
    mesh.material.toneMapped = true;
    atmospheres.set(scene, mesh);
  }
  mesh.position.setFromMatrixPosition(camera.matrixWorld);
  if (rotate) mesh.rotation.copy(scene.backgroundRotation);
  else mesh.rotation.set(0, 0, 0);
  mesh.scale.setScalar(camera.far * 0.99);
  mesh.updateMatrixWorld();
  return mesh;
}

export function skyMesh(scene, camera, exposure, daylight, cubeSky = false, tone, solid) {
  if (solid?.isColor && !daylight) return screenPlane(scene, camera, null, 1, solid);
  if (daylight) {
    if (!camera?.isPerspectiveCamera || !Number.isFinite(camera.far) || camera.far <= camera.near)
      fail('Sky requires a finite perspective camera');
    return proceduralDome(scene, camera, false);
  }
  const map = panorama(scene.background);
  if (map?.image?.atmosphere)
    fail('Add the Sky object for display and assign the probe to scene.environment');
  if (!map?.isTexture) return null;
  if (map.mapping === UVMapping) return screen(scene, camera, map);
  const hdr = map.type === HalfFloatType;
  if (
    map.mapping !== EquirectangularReflectionMapping ||
    map.format !== RGBAFormat ||
    map.isCubeTexture ||
    map.isCompressedTexture ||
    map.isVideoTexture ||
    map.isRenderTargetTexture ||
    map.isDataArrayTexture ||
    map.isData3DTexture ||
    (!hdr && map.type !== UnsignedByteType) ||
    (hdr && (!map.isDataTexture || map.colorSpace === SRGBColorSpace)) ||
    ![NoColorSpace, LinearSRGBColorSpace, SRGBColorSpace].includes(map.colorSpace)
  )
    fail('expected an equirectangular RGBA8 or linear RGBA16F panorama');
  const intensity = scene.backgroundIntensity ?? 1;
  // Renderer encodes the neutral curve as -1-exposure in its view packet.
  if (tone === NeutralToneMapping && exposure <= -1) exposure = -1 - exposure;
  if (
    !Number.isFinite(scene.backgroundBlurriness ?? 0) ||
    scene.backgroundBlurriness < 0 ||
    scene.backgroundBlurriness > 1 ||
    (scene.backgroundBlurriness > 0 && scene.background !== scene.environment) ||
    !camera?.isPerspectiveCamera ||
    !Number.isFinite(camera.far) ||
    camera.far <= camera.near ||
    !Number.isFinite(intensity) ||
    intensity < 0 ||
    (exposure !== null && (!Number.isFinite(exposure) || exposure < 0))
  )
    fail(
      'use a finite perspective background, nonnegative intensity and blurriness in [0, 1]. Blurring requires a panorama or cube shared with scene.environment',
    );
  const image = map.image;
  if (!image?.width || !image.height || (map.isDataTexture && !image.data)) return null;
  if (
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width < 1 ||
    image.height < 1
  )
    fail('invalid panorama dimensions');
  if (
    cubeSky === 'linear-hdr' ||
    scene.backgroundBlurriness > 0 ||
    (scene.background === scene.environment && scene.background.isPMREMTexture)
  ) {
    // The local sphere position rotates the lookup independently of the
    // environment light. There is no CPU-converted panorama to reupload.
    return proceduralDome(scene, camera, true);
  }
  if (cubeSky && !daylight) {
    // Reuse the resident, unfiltered source faces. Their sky direction
    // is the local sphere normal, independent of the probe rotation.
    let mesh = cubeSkies.get(scene);
    if (!mesh) {
      mesh = sphere();
      mesh.material.map = null;
      cubeSkies.set(scene, mesh);
    }
    mesh.material.envMap = scene.background;
    mesh.material.color.setScalar(intensity);
    mesh.material.toneMapped = map.colorSpace !== SRGBColorSpace;
    mesh.position.setFromMatrixPosition(camera.matrixWorld);
    mesh.rotation.copy(scene.backgroundRotation);
    mesh.scale.setScalar(camera.far * 0.99);
    mesh.updateMatrixWorld();
    return mesh;
  }
  let current = cache.get(scene);
  const version = map.source.version;
  if (
    !current ||
    current.source !== map ||
    current.image !== image ||
    current.version !== version ||
    current.type !== map.type ||
    current.space !== map.colorSpace ||
    current.intensity !== intensity ||
    current.exposure !== exposure ||
    current.tone !== tone ||
    current.flip !== map.flipY
  ) {
    const pixels = convert(map, exposure, intensity, tone);
    const mesh = current?.mesh ?? sphere();
    const texture = mesh.material.map;
    texture.image = pixels;
    texture.flipY = map.flipY;
    texture.needsUpdate = true;
    current = {
      mesh,
      source: map,
      image,
      version,
      type: map.type,
      space: map.colorSpace,
      intensity,
      exposure,
      tone,
      flip: map.flipY,
    };
    cache.set(scene, current);
  }
  const mesh = current.mesh;
  mesh.position.setFromMatrixPosition(camera.matrixWorld);
  mesh.rotation.copy(scene.backgroundRotation);
  mesh.scale.setScalar(camera.far * 0.99);
  mesh.updateMatrixWorld();
  return mesh;
}
