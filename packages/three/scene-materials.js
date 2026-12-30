// Resolve the effective material inputs every draw. Many edits bypass Material.version.
import {
  Material,
  CubeRefractionMapping,
  MultiplyOperation,
  BackSide,
  FrontSide,
  LessEqualDepth,
  AdditiveBlending,
  ClampToEdgeWrapping,
  NearestFilter,
  LinearFilter,
  Color,
} from './three.core.js';
import { filterBits, generatedMips, mipFlags } from './texture-sampling.js';
import { fail } from './scene-resources.js';

export const activeAO = (m) => (m.aoMapIntensity === 0 ? null : m.aoMap);
export function fragmentAO(m, backend) {
  const map = activeAO(m);
  return map &&
    backend.pbr_ao &&
    m.isMeshStandardMaterial &&
    (map.channel === 0 || map.channel === 1) &&
    !map.mipmaps?.length
    ? map
    : null;
}

export const byte = (x) => Math.round(Math.max(0, Math.min(x, 1)) * 255);
export const white = new Color(0xffffff);
const colorHex = Color.prototype.getHex;

export function sharedProbe(m, scene, backend) {
  const map = m.envMap;
  return !!(
    backend.physical_maps &&
    (m.isMeshStandardMaterial || basicCube(m)) &&
    map &&
    (map === scene.environment ||
      (basicCube(m) && !scene.environment) ||
      (!scene.environment && (map === scene.background || map.userData?.tideProbe === true)))
  );
}
export function basicCube(m) {
  // Zero reflectivity mutes only this surface. A shared background
  // must continue to use its original cube and mip chain.
  return (m.isMeshBasicMaterial || m.isMeshPhongMaterial) && m.envMap?.isCubeTexture;
}

// Additional camera records are sent only for materials that need them.
// The lighting palette retains its original eight words per entry.
export function clippingRow(planes, output, slot = -1) {
  for (const plane of planes ?? []) {
    if (!plane?.isPlane || !(plane.normal.lengthSq() > 0))
      fail('clippingPlanes must contain non-degenerate THREE.Plane values');
    output.push(16777222, slot, plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
  }
}
export function materialView(m, slot, local, output, pendingProbe) {
  const mode = m.isMeshNormalMaterial
    ? 1
    : pendingProbe || !basicCube(m)
      ? 0
      : m.envMap.mapping === CubeRefractionMapping
        ? 3
        : 2;
  const flags = mode | (local && m.clipIntersection ? 4 : 0) | (local && m.clipShadows ? 8 : 0);
  if (
    mode >= 2 &&
    (m.combine !== MultiplyOperation ||
      m.envMapRotation?.x ||
      m.envMapRotation?.y ||
      m.envMapRotation?.z ||
      ![m.reflectivity, m.refractionRatio].every((x) => x >= 0 && x <= 1))
  )
    fail('Basic and Phong cube maps require multiply, zero material rotation and factors in [0,1]');
  output.push(
    16777220,
    slot,
    flags,
    mode >= 2 ? m.reflectivity : 0,
    mode >= 2 ? m.refractionRatio : 0,
    local?.length ?? 0,
  );
  clippingRow(local, output, slot);
}
export function extendedSurface(m) {
  return (
    !!m.alphaMap ||
    (m.isMeshPhysicalMaterial &&
      !!(
        m.transmission !== 0 ||
        m.iridescence !== 0 ||
        m.sheen !== 0 ||
        m.anisotropy !== 0 ||
        (m.clearcoat > 0 &&
          (m.clearcoatNormalMap ||
            m.clearcoatMap ||
            (m.clearcoatRoughness > 0 && m.clearcoatRoughnessMap))) ||
        ((m.metalness !== 1 || m.metalnessMap) && (m.specularIntensityMap || m.specularColorMap)) ||
        m.ior !== 1.5 ||
        m.specularIntensity !== 1 ||
        !m.specularColor.equals(white)
      ))
  );
}

// Check effective inputs on each draw. Changing a scalar or map does not
// require material.needsUpdate, and dormant slots must remain harmless.
function strictMaterialIssue(m, scene, backend) {
  if (m.depthTest !== false && m.depthFunc !== undefined && m.depthFunc !== LessEqualDepth)
    return 'depthFunc is fixed for standard draws. Use LessEqualDepth or ShaderMaterial.';
  if (
    m.envMap &&
    !sharedProbe(m, scene, backend) &&
    (scene.environment || (m.envMapIntensity ?? m.reflectivity) !== 0)
  )
    return 'per-material envMap is not sampled. Use scene.environment on a standard material.';
  const mask = m.emissiveMap;
  if (mask && m.emissiveIntensity && (m.emissive?.r || m.emissive?.g || m.emissive?.b)) {
    const generate = generatedMips(mask);
    if (
      mask.mipmaps?.length ||
      (!generate && mask.minFilter !== NearestFilter && mask.minFilter !== LinearFilter)
    )
      return 'emissiveMap supports only automatically generated mipmaps. Use LinearMipmapLinearFilter minFilter with LinearFilter magFilter or disable mip filtering.';
    if (
      !backend.pbr_mips &&
      ((!generate && mask.magFilter !== mask.minFilter) || mask.anisotropy > 1)
    )
      return 'emissiveMap needs matching minFilter and magFilter and anisotropy = 1.';
  }
  if (activeAO(m) && !fragmentAO(m, backend))
    return "aoMap requires a standard material, UV0 or UV1 and an occlusion-capable backend. Bake it or explicitly set shaderPolicy = 'legacy'.";
  if (!m.isMeshPhysicalMaterial) return;
  let unsupported;
  if (m.transmission && !backend.physical_maps) unsupported = 'transmission';
  else if (m.alphaMap && !backend.physical_maps) unsupported = 'alphaMap';
  else if (m.sheen && !backend.physical_maps) unsupported = 'sheen';
  else if (m.iridescence && !backend.physical_maps) unsupported = 'iridescence';
  else if (m.anisotropy && !backend.physical_maps) unsupported = 'anisotropy';
  else if (m.metalness !== 1 || m.metalnessMap) {
    if (m.ior !== 1.5 && !backend.physical_maps) unsupported = 'ior';
    else if (m.specularIntensity !== 1 && !backend.physical_maps) unsupported = 'specularIntensity';
    else if (!m.specularColor.equals(white) && !backend.physical_maps)
      unsupported = 'specularColor';
    else if (m.specularIntensityMap && !backend.physical_maps) unsupported = 'specularIntensityMap';
    else if (m.specularColorMap && !backend.physical_maps) unsupported = 'specularColorMap';
  }
  if (unsupported)
    return unsupported + ' is unsupported. Restore its default or use ShaderMaterial.';
  if (m.clearcoat > 0) {
    if (m.clearcoatMap && !backend.physical_maps) unsupported = 'clearcoatMap';
    else if (m.clearcoatRoughnessMap && m.clearcoatRoughness > 0 && !backend.physical_maps)
      unsupported = 'clearcoatRoughnessMap';
    else if (m.clearcoatNormalMap && !backend.physical_maps) unsupported = 'clearcoatNormalMap';
    if (unsupported)
      return unsupported + ' is not sampled. Use scalar clearcoat and clearcoatRoughness.';
    if (!backend.pbr_maps || !backend.pbr_image)
      return 'clearcoat requires a PBR-capable backend. Update the backend or set clearcoat to 0.';
  }
}

export function describeMaterial(object, m, target) {
  const location = target ? 'target ' + target : 'canvas';
  return `${m.type} ${m.name || '#' + m.id} on ${object.name || '#' + object.id} (${location}): `;
}

// Reading the factors every pass is intentional. three.js does not increment
// material.version on basic edits such as roughness, opacity or color.set().
export function materialRow(
  m,
  perBatch,
  hdr,
  farDepth,
  flagsForMesh,
  exposure,
  old,
  side = m.side,
) {
  if (
    (m.envMap && m.reflectivity !== 0 && !m.isMeshStandardMaterial && !basicCube(m)) ||
    m.displacementMap
  )
    fail('unsupported material flags or maps on ' + m.type);
  let kind;
  if (m.isMeshBasicMaterial || m.isMeshNormalMaterial) kind = 0;
  else if (m.isMeshLambertMaterial) kind = 1;
  else if (m.isMeshToonMaterial) kind = 2;
  else if (m.isMeshPhongMaterial || m.isMeshStandardMaterial) kind = 3;
  else fail('unsupported material ' + m.type);
  const rough = m.roughness ?? (m.isMeshPhongMaterial ? Math.sqrt(2 / (m.shininess + 2)) : 1);
  const base = perBatch && !m.isMeshNormalMaterial ? m.color : white;
  // Pack flags into one exactly representable 24-bit integer. The low
  // five bits encode lighting model, shadow participation and vertex tint.
  // The renderer stores these two bytes in the upper 16 bits of the
  // material word. Retain the raw values too: edits do not bump version.
  const opacity = m.opacity;
  const alphaTest = m.alphaTest ?? 0;
  const coverage =
    opacity === 1 && alphaTest === 0
      ? 0
      : old && old.opacity === opacity && old.alphaTest === alphaTest
        ? old.row[3] & 0xffff00
        : ((255 - byte(opacity)) << 8) | (byte(alphaTest) << 16);
  const flags =
    kind |
    flagsForMesh |
    (m.transparent ? 32 : 0) |
    (m.depthWrite === false ? 64 : 0) |
    (m.depthTest === false ? 128 : 0) |
    coverage;
  // Integral multiples of two keep metallic = 1 unambiguous.
  const switches =
    (m.fog === false ? 2 : 0) |
    (farDepth ? 4 : 0) |
    (m.transparent && m.blending === AdditiveBlending ? 8 : 0) |
    (m.emissiveMap && m.emissiveMap === m.map ? 16 : 0) |
    (m.map?.wrapS === ClampToEdgeWrapping ? 32 : 0) |
    (m.map?.wrapT === ClampToEdgeWrapping ? 64 : 0) |
    (m.polygonOffset && (m.polygonOffsetFactor < 0 || m.polygonOffsetUnits < 0) ? 128 : 0) |
    (hdr ? 512 : 0) |
    (m.flatShading && !m.wireframe ? 4096 : 0) |
    (side === BackSide ? 1024 : side === FrontSide ? 2048 : 0);
  let metal = (m.metalness ?? 0) + switches;
  if (exposure !== null && m.toneMapped === false) metal += 256;
  const e = m.emissive;
  const emission =
    !e || (e.getHex === colorHex && e.r === 0 && e.g === 0 && e.b === 0) ? 0 : (e.getHex() ?? 0);
  const intensity = m.emissiveIntensity ?? 0;
  const a = old?.row;
  if (
    a &&
    a[0] === base.r &&
    a[1] === base.g &&
    a[2] === base.b &&
    a[3] === flags &&
    a[4] === metal &&
    a[5] === rough &&
    a[6] === emission &&
    a[7] === intensity
  )
    return old;
  const row = [base.r, base.g, base.b, flags, metal, rough, emission, intensity];
  return { row, style: row.join(','), pass: 0, slot: -1, opacity, alphaTest };
}

export class SceneMaterials {
  #warnedClearcoat = new WeakSet();
  #warnedTransmission = new WeakSet();
  #warnedNormalFilter = new WeakSet();

  // Pure validation for built-ins with no map, custom shader or backend
  // dependency. A hit means validate() would succeed, surface() would be
  // false and shareable() true. Read these channels on the first use each
  // pass, including edits that leave Material.version unchanged.
  simple(m, strict) {
    return (
      (m.isMeshStandardMaterial || m.isMeshBasicMaterial || m.isMeshLambertMaterial) &&
      !m.isMeshPhysicalMaterial &&
      !m.isMeshPhongMaterial &&
      !m.isShaderMaterial &&
      !m.isNodeMaterial &&
      !m.isNodeEffect &&
      !m.tideProgram &&
      !m.transmission &&
      !m.map &&
      !m.envMap &&
      !m.alphaMap &&
      !m.aoMap &&
      !m.emissiveMap &&
      !m.roughnessMap &&
      !m.metalnessMap &&
      !m.normalMap &&
      !m.bumpMap &&
      !m.specularMap &&
      !m.displacementMap &&
      !m.lightMap &&
      (!strict || m.depthFunc === LessEqualDepth) &&
      m.onBeforeCompile === Material.prototype.onBeforeCompile
    );
  }

  // These cases have object-specific diagnostics, counters or shader
  // transforms. Only skip repeated pure checks for the other built-ins.
  shareable(m) {
    return !(
      m.isShaderMaterial ||
      m.isNodeMaterial ||
      m.isMeshPhysicalMaterial ||
      m.emissiveMap ||
      m.aoMap ||
      m.envMap ||
      (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
    );
  }

  validate(object, m, scene, backend, info, target, strict) {
    if (m.isNodeEffect)
      fail(describeMaterial(object, m, target) + 'colorNode expressions require a QuadMesh.');
    if (m.transmission > 0 && !backend.physical_maps)
      fail(
        describeMaterial(object, m, target) + 'transmission requires a physical surface backend',
      );
    if (strict) {
      if (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
        fail(
          describeMaterial(object, m, target) +
            'onBeforeCompile is unsupported. Use ShaderMaterial with explicit GLSL.',
        );
      if (m.isShaderMaterial) return;
      if (m.isMeshNormalMaterial && (m.normalMap || m.bumpMap))
        fail(
          'MeshNormalMaterial supports flat or smooth geometry normals without normal or bump maps.',
        );
      const issue = strictMaterialIssue(m, scene, backend);
      if (issue) fail(describeMaterial(object, m, target) + issue);
      if (
        m.isMeshPhysicalMaterial &&
        m.clearcoat > 0 &&
        !this.#warnedClearcoat.has(m) &&
        (byte(m.clearcoat) / 255 !== m.clearcoat ||
          byte(m.clearcoatRoughness) / 255 !== m.clearcoatRoughness)
      ) {
        const message =
          describeMaterial(object, m, target) +
          'clearcoat and clearcoatRoughness are quantized to 8 bits per scalar.';
        this.#warnedClearcoat.add(m);
        (info.warnings ??= []).push({
          code: 'CLEARCOAT_UNORM8',
          materialId: m.id,
          objectId: object.id,
          message,
        });
        globalThis.console?.warn?.('Tide3D: ' + message);
      }
    }
  }

  surface(object, m, scene, backend, info, target, counters) {
    if (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
      counters.customHooks++;
    // Lambert and Phong use the same per-fragment emission term as Standard.
    const emissionCapable =
      m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial;
    if (m.emissiveMap && m.emissiveMap !== m.map) {
      if (!emissionCapable || !backend.pbr_maps || !backend.pbr_image)
        fail(
          describeMaterial(object, m, target) +
            'independent emissiveMap requires a standard, Lambert or Phong material and a PBR-capable backend.',
        );
      if (m.emissiveIntensity > 0) counters.independentEmissiveMaps++;
    }
    const sampledAO = fragmentAO(m, backend);
    const extended = extendedSurface(m);
    if (extended && !backend.physical_maps)
      fail('physical or alpha maps require an updated renderer');
    const pbr = !!(
      sampledAO ||
      m.roughnessMap ||
      m.metalnessMap ||
      (!m.isMeshPhongMaterial && (m.normalMap || m.bumpMap)) ||
      (m.isMeshPhysicalMaterial && m.clearcoat > 0 && backend.pbr_maps && backend.pbr_image)
    );
    if (
      m.isMeshPhongMaterial &&
      (m.specularMap || m.normalMap || m.bumpMap) &&
      (!backend.pbr_maps || !backend.pbr_image)
    )
      fail('Phong specular and normal maps require a surface-capable backend');
    const surface =
      !!(m.tideProgram && m.map) ||
      extended ||
      pbr ||
      (m.isMeshPhongMaterial && backend.pbr_maps && !!backend.pbr_image) ||
      !!(m.emissiveMap && emissionCapable && backend.pbr_maps && backend.pbr_image);
    if (pbr && (!m.isMeshStandardMaterial || !backend.pbr_maps || !backend.pbr_image))
      fail('unsupported material or backend for standard surface maps');
    if (m.map?.mipmaps?.length) {
      let flags;
      try {
        flags = mipFlags(m.map);
      } catch (e) {
        fail(describeMaterial(object, m, target) + 'map: ' + e.message);
      }
      if (flags && (!backend.mip_base || surface || m.isPointsMaterial))
        fail(
          describeMaterial(object, m, target) +
            'map.mipmaps needs a mesh with only a base texture and an updated renderer. Remove auxiliary maps or use ShaderMaterial.',
        );
    }
    for (const key of ['roughnessMap', 'metalnessMap', 'normalMap', 'specularMap'])
      if (
        m[key]?.mipmaps?.length &&
        m[key].minFilter !== NearestFilter &&
        m[key].minFilter !== LinearFilter
      )
        fail(
          describeMaterial(object, m, target) +
            key +
            '.mipmaps unsupported. Use a single level or ShaderMaterial.',
        );
    const ao = sampledAO ? null : activeAO(m);
    if (sampledAO) counters.fragmentAO++;
    if (ao) counters.vertexAO++;
    const anisotropicNormal =
      m.isMeshPhysicalMaterial &&
      [m.normalMap, m.clearcoat > 0 && m.clearcoatNormalMap].some(
        (map) => map?.anisotropy > 1 && (!backend.pbr_mips || filterBits(map) >> 3 === 0),
      );
    if (
      m.isMeshPhysicalMaterial &&
      (m.clearcoat > 0 ||
        m.transmission > 0 ||
        m.iridescence > 0 ||
        m.sheen > 0 ||
        m.anisotropy > 0 ||
        anisotropicNormal)
    )
      counters.physicalApproximations++;
    if (anisotropicNormal && !this.#warnedNormalFilter.has(m)) {
      this.#warnedNormalFilter.add(m);
      (info.warnings ??= []).push({
        code: 'PHYSICAL_NORMAL_FILTER',
        materialId: m.id,
        objectId: object.id,
        message:
          describeMaterial(object, m, target) +
          'physical normal maps use isotropic filtering. Requested anisotropy is ignored.',
      });
    }
    if (m.transmission > 0 && !this.#warnedTransmission.has(m)) {
      this.#warnedTransmission.add(m);
      (info.warnings ??= []).push({
        code: 'TRANSMISSION_SCREEN_SPACE',
        materialId: m.id,
        objectId: object.id,
        message:
          describeMaterial(object, m, target) +
          'Screen-space transmission uses up to eight sorted layers. Distant batches share one input beyond this limit. Overlapping surfaces sort by object center. Instances within a batch, other transparent objects and custom shaders do not refract one another.',
      });
    }
    if (m.envMap && scene.environment && !sharedProbe(m, scene, backend))
      fail('per-material envMap overrides of scene.environment are unsupported');
    if (m.envMap && m.envMapIntensity !== 0 && !sharedProbe(m, scene, backend))
      counters.environmentApproximations++;
    return surface;
  }
}
