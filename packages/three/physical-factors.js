// Shared UV samples for MeshPhysicalMaterial. The shader consumes one
// bit per property, independently of the texture's assigned binding.
import {
  LinearSRGBColorSpace,
  NoColorSpace,
  SRGBColorSpace,
  UVMapping,
  RGBAFormat,
  UnsignedByteType,
} from './three.core.js';
import { filterBits, generatedMips } from './texture-sampling.js';

export function validateSurfaceMap(map, slot, allowSRGB) {
  if (
    !map.isTexture ||
    map.mapping !== UVMapping ||
    map.type !== UnsignedByteType ||
    map.format !== RGBAFormat ||
    (map.channel !== 0 && !(slot === 4 && map.channel === 1)) ||
    map.isCubeTexture ||
    map.isCompressedTexture ||
    map.isVideoTexture ||
    map.isDataArrayTexture ||
    map.isData3DTexture ||
    map.isRenderTargetTexture ||
    (map.colorSpace !== NoColorSpace &&
      map.colorSpace !== LinearSRGBColorSpace &&
      !(allowSRGB && map.colorSpace === SRGBColorSpace))
  )
    throw new TypeError(
      slot === 3
        ? 'Tide3D: expected a linear or sRGB 2D RGBA8 emissiveMap on UV0'
        : 'Tide3D: expected a linear 2D RGBA8 surface map on UV0',
    );
}

// Slot order is independent of material property assignment order. The first
// two are also the ordinary roughness/metalness bindings on standard draws.
const word = { 0: 118, 1: 119, 6: 106, 7: 107 };
const available = [6, 7, 0, 1];
export const factorSlot = (i) => word[i] !== undefined;

function sameSample(a, b) {
  return (
    a === b ||
    (a.source &&
      a.source === b.source &&
      a.colorSpace === b.colorSpace &&
      a.flipY === b.flipY &&
      a.wrapS === b.wrapS &&
      a.wrapT === b.wrapT &&
      generatedMips(a) === generatedMips(b) &&
      filterBits(a) === filterBits(b) &&
      a.matrix.equals(b.matrix))
  );
}

export function planPhysicalFactors(m, maps, params) {
  maps[0] = maps[1] = null;
  function assign(name, bit, allowSRGB = false, preferred) {
    const map = m[name];
    // Validate even an alias, before comparing it with a live slot. A
    // data channel must never inherit an sRGB RGB sample by accident.
    validateSurfaceMap(map, preferred, allowSRGB);
    if (map.mipmaps?.length && preferred === undefined)
      throw new TypeError('Tide3D: manual physical texture mip levels are unsupported');
    if (map.matrixAutoUpdate) map.updateMatrix();
    const shared = available.find((i) => maps[i] && sameSample(maps[i], map));
    const slot = shared ?? preferred ?? available.find((i) => !maps[i]);
    if (slot === undefined)
      throw new RangeError(
        'Tide3D: At most four distinct physical factor samples including roughness and metalness. Pack channels or share UV and sampler settings for ' +
          name,
      );
    maps[slot] = map;
    // Bit 13 distinguishes masks from the old single-property selector.
    params[word[slot]] |= (1 << 13) | (1 << bit);
  }
  visitFactors(m, assign);
}

// Keep geometry requirements, disposal subscriptions and the GPU plan in
// sync. The visitor sees texture aliases too, even if they share a sample.
export function visitFactors(m, visitor) {
  let active = false;
  function visit(name, bit, allowSRGB, preferred) {
    if (!m[name]) return;
    active = true;
    visitor?.(name, bit, allowSRGB, preferred);
  }
  // Match physical_factors in driven/shading.wgsl. Alpha is linear in
  // both views, so a tint and its intensity may share one sRGB RGBA map.
  visit('roughnessMap', 11, true, 0);
  visit('metalnessMap', 12, true, 1);
  if (!m.isMeshPhysicalMaterial) return active;
  if (m.transmission > 0) {
    visit('transmissionMap', 9);
    if (m.thickness > 0) visit('thicknessMap', 10);
  }
  if (m.clearcoat > 0) {
    visit('clearcoatMap', 0);
    if (m.clearcoatRoughness > 0) visit('clearcoatRoughnessMap', 1);
  }
  if (m.metalness !== 1 || m.metalnessMap) {
    visit('specularIntensityMap', 2, true);
    visit('specularColorMap', 3, true);
  }
  if (m.iridescence > 0) {
    visit('iridescenceMap', 4);
    visit('iridescenceThicknessMap', 5);
  }
  if (m.sheen > 0) {
    visit('sheenColorMap', 6, true);
    visit('sheenRoughnessMap', 7, true);
  }
  if (m.anisotropy > 0) visit('anisotropyMap', 8);
  return active;
}
