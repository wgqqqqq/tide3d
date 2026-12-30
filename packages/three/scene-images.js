// Base colors are weak backend references. Auxiliary surface textures have
// explicit handles and may be shared by several slots of the same material.
import {
  ClampToEdgeWrapping,
  RepeatWrapping,
  MirroredRepeatWrapping,
  TangentSpaceNormalMap,
  NearestFilter,
  LinearSRGBColorSpace,
  SRGBColorSpace,
  NoColorSpace,
  UVMapping,
  RGBAFormat,
  UnsignedByteType,
  Vector2,
} from './three.core.js';
import { filterBits, generatedMips, packMips, sceneMipFlags } from './texture-sampling.js';
import { byte, extendedSurface, fragmentAO } from './scene-materials.js';
import { fail, noPixels, unchanged } from './scene-resources.js';

export function pixels(map) {
  const image = map?.image;
  if (!image) return [0, 0, noPixels];
  const { width, height } = image;
  if (!width || !height) return [0, 0, noPixels];
  if (image.data) {
    if (!(image.data instanceof Uint8Array) || image.data.length !== width * height * 4)
      fail('use a packed RGBA8 DataTexture');
    return [width, height, image.data];
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) fail('could not create a texture decoder');
  ctx.drawImage(image, 0, 0, width, height);
  return [width, height, new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer)];
}

// Sample AO on upload, using its own UV channel. The result modulates the
// interpolated tint, so this is per-vertex occlusion, not a second GPU map.
const aoPixels = new WeakMap();
export function readAO(map, coords, amount) {
  const source = map.source ?? map;
  let entry = aoPixels.get(source);
  if (!entry || entry.version !== source.version || entry.image !== map.image) {
    entry = { version: source.version, image: map.image, data: pixels(map) };
    aoPixels.set(source, entry);
  }
  const [w, h, bytes] = entry.data,
    uv = new Vector2();
  return (i) => {
    if (!w) return 1;
    map.transformUv(uv.fromBufferAttribute(coords, i));
    const x = Math.min(w - 1, Math.max(0, Math.floor(uv.x * w)));
    const y = Math.min(h - 1, Math.max(0, Math.floor(uv.y * h)));
    return 1 + amount * (bytes[(y * w + x) * 4] / 255 - 1);
  };
}

// A successful upload replaces the previous mesh even if a later mip bind
// fails. Never leave a JS reference to a base image the backend has dropped.
function uploaded(batch, record) {
  batch.uploaded = true;
  if (batch.image === record) return;
  if (batch.image) batch.image.refs--;
  if (record) record.refs++;
  batch.image = record;
}

// The GPU cache is weak. Track the batches that still own a revision, even
// when two versions are briefly resident during a multi-batch update.
export class Images {
  #records = new WeakMap();
  #next = 0;
  points(backend, batch, packed, map, counters) {
    if (
      map &&
      (map.isCubeTexture || map.isCompressedTexture || map.isVideoTexture || map.channel !== 0)
    )
      fail('only ordinary 2D color maps on UV0 are supported');
    const source = map?.source ?? map;
    const record = source && this.#records.get(source)?.get(sceneMipFlags(map, backend, batch));
    if (map && (!record?.refs || record.version !== source.version || record.image !== map.image)) {
      // First or changed image. Reuse the regular texture lifecycle.
      const { data, indices } = packed.take();
      counters.transferCalls++;
      counters.transferBytes += data.byteLength + indices.byteLength;
      this.upload(backend, batch, data, indices, map, counters);
    } else {
      packed.upload(batch.id, record?.id ?? 0);
      uploaded(batch, record);
      if (record) counters.textureReuses++;
      const bytes = packed.count * (4 * 32 + 6 * 4);
      counters.geometryBytes += bytes;
      counters.nativeQuadBytes += bytes;
    }
    batch.state = null;
    batch.geometry = null;
    batch.triangles = packed.count * 2;
    return true;
  }
  upload(backend, batch, data, indices, map, counters) {
    let record, decoded, surface, image;
    const flags = sceneMipFlags(map, backend, batch);
    if (flags && (flags & 128 || !backend.pbr_mips)) {
      const levels = flags & 128 ? packMips(map) : pixels(map)[2];
      backend.upload(batch.id, data, indices, 0, 0, noPixels, 0);
      uploaded(batch, null);
      backend.mip_base(batch.id, map.image.width, map.image.height, flags, levels);
      counters.geometryBytes += data.byteLength + indices.byteLength;
      counters.transferCalls++;
      counters.textureBytes += levels.byteLength;
      counters.textureUploads++;
      return;
    }
    if (map?.image?.width && map.image.height) {
      const source = map.source ?? map;
      record = this.#records.get(source)?.get(flags);
      if (
        !record ||
        !record.refs ||
        record.version !== source.version ||
        record.image !== map.image
      ) {
        surface = backend.uploadCanvas ? globalThis.__tideHost?.canvasSource?.(map.image) : null;
        if (surface == null && backend.uploadImage)
          image = globalThis.__tideHost?.imageSource?.(map.image);
        if (surface == null && image == null) decoded = pixels(map);
        record = { id: ++this.#next, refs: 0, version: source.version, image: map.image };
        counters.textureUploads++;
        const bytes = decoded ? decoded[2].byteLength : map.image.width * map.image.height * 4;
        counters.textureBytes += bytes;
        if (surface != null) counters.canvasUploadBytes += bytes;
        if (image != null) counters.imageUploadBytes += bytes;
      } else counters.textureReuses++;
    }
    counters.geometryBytes += data.byteLength + indices.byteLength;
    if (image != null) {
      backend.uploadImage(
        batch.id,
        data,
        indices,
        map.image.width,
        map.image.height,
        image,
        record.id,
        flags,
      );
    } else if (surface != null) {
      backend.uploadCanvas(
        batch.id,
        data,
        indices,
        map.image.width,
        map.image.height,
        surface,
        record.id,
        flags,
      );
    } else
      backend.upload(
        batch.id,
        data,
        indices,
        ...(decoded ?? [0, 0, noPixels]),
        record?.id ?? 0,
        flags,
      );
    if (record && !record.refs) {
      const source = map.source ?? map;
      let variants = this.#records.get(source);
      if (!variants) this.#records.set(source, (variants = new Map()));
      variants.set(flags, record);
    }
    uploaded(batch, record);
  }
}

function wrapMode(value) {
  if (value === ClampToEdgeWrapping) return 1;
  if (value === RepeatWrapping) return 2;
  if (value === MirroredRepeatWrapping) return 3;
  fail('unsupported surface wrapping mode');
}

// SurfaceMaps in driven/shading.wgsl. Preserve raw UV0 in the vertex stream
// and apply each affine transform separately, before wrapping and image flip.
function writeTransform(dst, offset, map, filtering = false) {
  if (map.matrixAutoUpdate) map.updateMatrix();
  const e = map.matrix.elements;
  dst.set(
    [
      e[0],
      e[3],
      e[6],
      wrapMode(map.wrapS) + (filtering ? filterBits(map) * 4 : 0),
      e[1],
      e[4],
      e[7],
      wrapMode(map.wrapT) * (map.flipY ? -1 : 1),
    ],
    offset,
  );
}

// Revisions are keyed by Source. The GPU can expose the same bytes through
// linear and sRGB views, without uploading another copy for emissiveMap.
export class SurfaceImages {
  #records = new WeakMap();
  // The same Source may feed a linear ORM texture and an sRGB emissive
  // texture. They only share an allocation when the mip contents match.
  #linearMips = new WeakMap();
  #srgbMips = new WeakMap();
  #next = 0;

  // Compare per slot. The same image may occupy roughness and metalness,
  // and unchanged slots already have a reference in the current binding.
  release(backend, records, counters, keep) {
    if (!records) return;
    for (let i = 0; i < records.length; i++) {
      const record = records[i];
      if (record && record !== keep?.[i] && --record.refs === 0) {
        backend.pbr_image(record.id, 0, 0, noPixels);
        counters.transferCalls++;
      }
    }
  }

  sync(backend, batch, replaced, counters) {
    // Upload resets the Rust binding, even if validation below throws.
    if (replaced) batch.surfaceParams = null;
    const m = batch.material;
    const ao = fragmentAO(m, backend);
    // Phong and metallic/roughness are mutually exclusive. Use the first
    // surface slot for the Phong specular mask without another GPU binding.
    const maps = [
      m.isMeshPhongMaterial ? m.specularMap : m.roughnessMap,
      m.metalnessMap,
      m.normalMap ?? m.bumpMap,
      m.emissiveMap,
    ];
    const physical = extendedSurface(m);
    if (ao || physical) maps.push(ao);
    const params = new Float32Array(physical ? 120 : m.isMeshPhongMaterial ? 60 : ao ? 56 : 48);
    if (physical) {
      if (!backend.physical_maps) fail('physical surface requires an updated renderer');
      const transmitting = m.transmission > 0;
      maps.push(
        m.clearcoat > 0 ? m.clearcoatNormalMap : null,
        transmitting ? m.transmissionMap : null,
        transmitting && m.thickness > 0 ? m.thicknessMap : null,
        m.alphaMap,
      );
      // Physical factors share two sampled textures within WebGPU's
      // portable binding limit. Zero denotes the default transmission R
      // and thickness G slots. Never silently discard a third active map.
      function factor(map, kind) {
        if (!map) return;
        const i = !maps[6] ? 6 : !maps[7] ? 7 : -1;
        if (i < 0)
          fail(
            'At most two active factor maps across transmission, thickness, clearcoat, specular, iridescence, sheen and anisotropy',
          );
        maps[i] = map;
        params[100 + i] = kind;
      }
      if (m.clearcoat > 0) {
        factor(m.clearcoatMap, 1);
        if (m.clearcoatRoughness > 0) factor(m.clearcoatRoughnessMap, 2);
      }
      if (m.isMeshPhysicalMaterial && (m.metalness !== 1 || m.metalnessMap)) {
        factor(m.specularIntensityMap, 3);
        factor(m.specularColorMap, m.specularColorMap?.colorSpace === SRGBColorSpace ? 5 : 4);
      }
      if (maps[5]) m.clearcoatNormalScale.toArray(params, 92);
      if (m.isMeshPhysicalMaterial) {
        params[94] = m.transmission;
        params[95] = m.ior;
        m.specularColor.toArray(params, 96);
        params[99] = m.specularIntensity;
        for (const name of ['iridescence', 'sheen', 'anisotropy'])
          if (!(m[name] >= 0 && m[name] <= 1)) fail(name + ' must be in [0, 1]');
        if (m.iridescence > 0) {
          const high = m.iridescenceThicknessMaximum;
          // A scalar film takes only the maximum, including a zero-thickness
          // override below the default 100 nm texture minimum.
          const low = m.iridescenceThicknessMap ? m.iridescenceThicknessMinimum : high;
          if (!(m.iridescenceIOR >= 1 && low >= 0 && high >= low))
            fail('iridescence requires an IOR >= 1 and ordered nonnegative film thicknesses');
          params.set([m.iridescence, m.iridescenceIOR, low, high], 108);
          factor(m.iridescenceMap, 6);
          factor(m.iridescenceThicknessMap, 7);
        }
        if (m.sheen > 0) {
          if (!(m.sheenRoughness >= 0 && m.sheenRoughness <= 1))
            fail('sheenRoughness must be in [0, 1]');
          const { r, g, b } = m.sheenColor;
          params.set([r * m.sheen, g * m.sheen, b * m.sheen, m.sheenRoughness], 112);
          factor(m.sheenColorMap, m.sheenColorMap?.colorSpace === SRGBColorSpace ? 9 : 8);
          factor(m.sheenRoughnessMap, 10);
        }
        if (m.anisotropy > 0) {
          if (!Number.isFinite(m.anisotropyRotation)) fail('anisotropyRotation must be finite');
          params[116] = m.anisotropy * Math.cos(m.anisotropyRotation);
          params[117] = m.anisotropy * Math.sin(m.anisotropyRotation);
          factor(m.anisotropyMap, 11);
        }
      }
      if (transmitting) {
        if (!(m.thickness >= 0 && m.attenuationDistance > 0))
          fail('transmission needs nonnegative thickness and positive attenuationDistance');
        if (!(Number.isFinite(m.dispersion) && m.dispersion >= 0))
          fail('dispersion must be finite and nonnegative');
        // Physical and Phong are mutually exclusive. Word 59 stays zero.
        params[56] = m.dispersion;
        params[57] = batch.glassFaces * (m.transparent && !m.forceSinglePass ? 2 : 1);
        m.attenuationColor.toArray(params, 100);
        params[103] = 1 / m.attenuationDistance;
        params[104] = m.thickness;
      }
      params[105] = Number(m.alphaMap?.magFilter === NearestFilter);
      if (
        m.isMeshPhysicalMaterial &&
        !(
          m.transmission >= 0 &&
          m.transmission <= 1 &&
          m.ior >= 1 &&
          m.specularIntensity >= 0 &&
          m.specularIntensity <= 1
        )
      )
        fail(
          'physical material requires transmission and specularIntensity in [0, 1] and ior >= 1',
        );
    }
    if (m.isMeshPhongMaterial) {
      if (m.specularMap?.colorSpace === SRGBColorSpace) params[2] = -1;
      m.specular.toArray(params, 56);
      // Reserve zero for the standard path, including older surface records.
      params[59] = 1 + Math.max(m.shininess, 0);
    }
    if (ao) params[47] = m.aoMapIntensity;
    if (m.isMeshPhysicalMaterial && m.clearcoat > 0) {
      if (!Number.isFinite(m.clearcoat) || !Number.isFinite(m.clearcoatRoughness))
        fail('invalid clearcoat');
      // Two UNORM8 values share the spare surface control, exactly representable in f32.
      params[3] = byte(m.clearcoat) + 256 * byte(m.clearcoatRoughness);
    }
    // Low sixteen bits hold clearcoat. Independent flags select the
    // color views and the derivative height map in the normal slot.
    if (m.roughnessMap?.colorSpace === SRGBColorSpace) params[3] += 65536;
    if (m.metalnessMap?.colorSpace === SRGBColorSpace) params[3] += 131072;
    if (!m.normalMap && m.bumpMap) {
      params[3] += 262144;
      params[0] = m.bumpScale;
    }
    if (m.map) writeTransform(params, 4, m.map);
    if (m.normalMap) {
      if (m.normalMapType !== TangentSpaceNormalMap)
        fail('only tangent-space normalMap is supported');
      params[0] = m.normalScale.x;
      params[1] = m.normalScale.y;
    }
    const records = [];
    try {
      for (const [i, map] of maps.entries()) {
        if (!map) {
          records.push(null);
          continue;
        }
        if (
          !map.isTexture ||
          map.mapping !== UVMapping ||
          map.type !== UnsignedByteType ||
          map.format !== RGBAFormat ||
          (map.channel !== 0 && !(i === 4 && map.channel === 1)) ||
          map.isCubeTexture ||
          map.isCompressedTexture ||
          map.isVideoTexture ||
          map.isDataArrayTexture ||
          map.isData3DTexture ||
          map.isRenderTargetTexture ||
          (map.colorSpace !== NoColorSpace &&
            map.colorSpace !== LinearSRGBColorSpace &&
            !(
              (i === 3 ||
                i === 0 ||
                i === 1 ||
                ((i === 6 || i === 7) && [5, 9].includes(params[100 + i]))) &&
              map.colorSpace === SRGBColorSpace
            ))
        )
          fail(
            i === 3
              ? 'expected a linear or sRGB 2D RGBA8 emissiveMap on UV0'
              : 'expected a linear 2D RGBA8 surface map on UV0',
          );
        if (!map.image?.width || !map.image.height) {
          counters.pendingSurfaceMaps++;
          records.push(null);
          continue;
        }
        if (i >= 5 && map.mipmaps?.length)
          fail('manual physical texture mip levels are unsupported');
        const generate = (i === 3 || !!backend.pbr_mips) && generatedMips(map);
        if (i === 3) {
          params[44] = Number(map.magFilter === NearestFilter);
          params[45] = Number(map.colorSpace === SRGBColorSpace);
          if (map === m.map) {
            // Reuse the base sample (including the linear view for data textures).
            const reuse = !generate || !!backend.mip_base;
            params[46] = reuse ? 1 : 2;
            if (reuse) {
              records.push(null);
              continue;
            }
          }
        }
        writeTransform(
          params,
          i >= 5 ? 60 + (i - 5) * 8 : i === 4 ? 48 : 12 + i * 8,
          map,
          !!backend.pbr_mips,
        );
        const source = map.source ?? map;
        const srgb = map.colorSpace === SRGBColorSpace;
        const cache = generate ? (srgb ? this.#srgbMips : this.#linearMips) : this.#records;
        let record = cache.get(source);
        if (!record?.refs || record.version !== source.version || record.image !== map.image) {
          const [width, height, bytes] = pixels(map);
          record = { id: ++this.#next, refs: 0, version: source.version, image: map.image };
          if (generate) {
            if (!backend.pbr_mips) fail('emissiveMap generated mipmaps require pbr_mips');
            backend.pbr_mips(record.id, width, height, bytes, srgb);
          } else backend.pbr_image(record.id, width, height, bytes);
          cache.set(source, record);
          counters.transferCalls++;
          counters.textureUploads++;
          counters.textureBytes += bytes.byteLength;
        } else counters.textureReuses++;
        if (record !== batch.surfaceRecords?.[i]) record.refs++;
        records.push(record);
      }
      if (!params.every(Number.isFinite))
        fail('expected finite surface transforms and normalScale');
      if (records[0] && maps[0] === maps[1]) params[2] = 1;
      counters.surfaceBatches++;
      if (unchanged(batch.surfaceParams, params) && unchanged(batch.surfaceRecords, records))
        return;
      const [rough, metal, normal, emission] = records.map((r) => r?.id ?? 0);
      if (physical) {
        const ids = Uint32Array.from(records, (r) => r?.id ?? 0);
        backend.physical_maps(batch.id, ids, params);
        counters.transferBytes += ids.byteLength;
      } else if (ao)
        backend.pbr_ao(batch.id, rough, metal, normal, params, emission, records[4]?.id ?? 0);
      else backend.pbr_maps(batch.id, rough, metal, normal, params, emission);
      counters.transferCalls++;
      counters.transferBytes += params.byteLength;
      counters.surfaceEdits++;
    } catch (error) {
      this.release(backend, records, counters, batch.surfaceRecords);
      throw error;
    }
    this.release(backend, batch.surfaceRecords, counters, records);
    batch.surfaceRecords = records;
    batch.surfaceParams = params;
  }
}
