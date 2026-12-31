// Shared by the scene and shader paths. The packed bits follow src/mips.rs.
import {
  RGBAFormat,
  NearestFilter,
  LinearFilter,
  LinearMipmapNearestFilter,
  NearestMipmapNearestFilter,
  LinearMipmapLinearFilter,
  NearestMipmapLinearFilter,
  ClampToEdgeWrapping,
  MirroredRepeatWrapping,
  LinearSRGBColorSpace,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
} from './three.core.js';

// A manual DataTexture chain includes level zero.
const usesLevels = (t) =>
  !!t?.mipmaps?.length && t.minFilter !== NearestFilter && t.minFilter !== LinearFilter;

export function generatedMips(t) {
  return (
    t.generateMipmaps &&
    !t.mipmaps?.length &&
    [
      NearestMipmapNearestFilter,
      LinearMipmapNearestFilter,
      NearestMipmapLinearFilter,
      LinearMipmapLinearFilter,
    ].includes(t.minFilter)
  );
}

// Shared by scene color maps and the per-slot surface samplers. The
// magnification and minification decisions are independent in three.js.
export function filterBits(t) {
  const { magFilter: mag, minFilter: min } = t;
  const aniso =
    mag === LinearFilter && min === LinearMipmapLinearFilter && generatedMips(t)
      ? Math.min(16, Math.max(1, Math.floor(t.anisotropy)))
      : 1;
  return (
    Number(mag === NearestFilter) |
    ([NearestFilter, NearestMipmapNearestFilter, NearestMipmapLinearFilter].includes(min) ? 2 : 0) |
    ([NearestMipmapNearestFilter, LinearMipmapNearestFilter].includes(min) ? 4 : 0) |
    ((aniso - 1) << 3)
  );
}

// Ordinary images stay on the shared upload path, including the native
// canvas and decoder shortcuts. Only level zero crosses the language boundary.
export const automatic = 4096;
export function sceneMipFlags(t, backend, batch) {
  if (!t) return 0;
  if (t.mipmaps?.length || !backend.pbr_mips || !backend.mip_base)
    return mipFlags(t, !!backend.mip_base && !batch.surface && !batch.material.isPointsMaterial);
  if (
    !t.image?.width ||
    !t.image.height ||
    t.type !== UnsignedByteType ||
    t.format !== RGBAFormat ||
    t.isRenderTargetTexture
  )
    return 0;
  return sampledImageFlags(t);
}
function sampledImageFlags(t) {
  const bits = filterBits(t);
  return (
    (generatedMips(t) ? automatic : 2048) |
    (bits & 1 ? 8 : 0) |
    ((bits & 6) << 7) |
    ((bits >> 3) << 15) |
    (t.wrapS === RepeatWrapping ? 16 : t.wrapS === MirroredRepeatWrapping ? 8192 : 0) |
    (t.wrapT === RepeatWrapping ? 1024 : t.wrapT === MirroredRepeatWrapping ? 16384 : 0) |
    (t.colorSpace === SRGBColorSpace ? 32 : 0)
  );
}
// Keep unsupported single-level sources on their existing upload path.
// A single-level DataTexture still needs the requested nearest/linear filter.
export function mipFlags(t, single = false) {
  const chain = usesLevels(t);
  if (
    !chain &&
    !(
      single &&
      t?.isDataTexture &&
      t.image?.width &&
      t.image.height &&
      t.image.data &&
      !t.mipmaps?.length &&
      !t.generateMipmaps &&
      (t.magFilter === NearestFilter || t.minFilter === NearestFilter) &&
      [NearestFilter, LinearFilter].includes(t.minFilter)
    )
  )
    return 0;
  const { minFilter: min, magFilter: mag } = t;
  const supported =
    t.isDataTexture &&
    !t.isDataArrayTexture &&
    !t.isData3DTexture &&
    t.type === UnsignedByteType &&
    t.format === RGBAFormat &&
    t.channel === 0 &&
    [NoColorSpace, LinearSRGBColorSpace, SRGBColorSpace].includes(t.colorSpace) &&
    [NearestFilter, LinearFilter].includes(mag) &&
    (!chain ||
      [
        NearestMipmapNearestFilter,
        LinearMipmapNearestFilter,
        NearestMipmapLinearFilter,
        LinearMipmapLinearFilter,
      ].includes(min)) &&
    [t.wrapS, t.wrapT].every((x) => x === RepeatWrapping || x === ClampToEdgeWrapping) &&
    t.anisotropy === 1 &&
    !t.premultiplyAlpha;
  if (!supported && !chain) return 0;
  if (!supported)
    throw Error(
      'Tide3D render targets: manual mipmaps require RGBA8 DataTexture UV0, linear or sRGB, clamp or repeat, anisotropy 1',
    );
  return (
    (chain ? 128 : 2048) |
    (mag === NearestFilter ? 8 : 0) |
    (t.wrapS === RepeatWrapping ? 16 : 0) |
    (t.colorSpace === SRGBColorSpace ? 32 : 0) |
    ([NearestFilter, NearestMipmapNearestFilter, NearestMipmapLinearFilter].includes(min)
      ? 256
      : 0) |
    ([NearestMipmapNearestFilter, LinearMipmapNearestFilter].includes(min) ? 512 : 0) |
    (t.wrapT === RepeatWrapping ? 1024 : 0)
  );
}
export function packMips(t) {
  const { width, height } = t.image;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    Math.min(width, height) <= 0 ||
    t.mipmaps.length !== Math.floor(Math.log2(Math.max(width, height))) + 1
  )
    throw Error(
      'Tide3D render targets: supply the complete mipmaps chain from level 0 through 1x1',
    );
  let bytes = 0;
  for (const [i, level] of t.mipmaps.entries()) {
    const w = Math.max(1, Math.floor(width / 2 ** i)),
      h = Math.max(1, Math.floor(height / 2 ** i));
    if (
      level?.width !== w ||
      level.height !== h ||
      !(level.data instanceof Uint8Array) ||
      level.data.length !== w * h * 4
    )
      throw Error(
        'Tide3D render targets: mipmaps[' +
          i +
          '] must be a packed ' +
          w +
          'x' +
          h +
          ' RGBA8 level',
      );
    bytes += level.data.length;
  }
  const out = new Uint8Array(bytes);
  let offset = 0;
  for (const level of t.mipmaps) {
    out.set(level.data, offset);
    offset += level.data.length;
  }
  return out;
}

// Only these sampling choices affect generated GLSL. Filtering and wrapping
// remain part of the uploaded image's sampler state.
export function shaderMipFlags(t) {
  if (
    t &&
    !t.isRenderTargetTexture &&
    t.type === UnsignedByteType &&
    t.format === RGBAFormat &&
    t.image?.width &&
    t.image.height &&
    generatedMips(t)
  ) {
    return sampledImageFlags(t);
  }
  return mipFlags(t, true);
}
export function shaderSampling(t) {
  if(t?.isRenderTargetTexture && generatedMips(t)) return 1 | automatic;
  return (
    Number(!!(t?.isRenderTargetTexture || t?.isDepthTexture || t?.flipY)) |
    (shaderMipFlags(t) & (128 | 2048 | automatic))
  );
}
