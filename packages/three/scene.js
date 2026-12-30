// The host keeps ownership of its graph, raycaster, controls and animation.
// Only versioned vertex data and changed instance streams cross the Wasm boundary.
import { mipFlags, packMips } from './targets.js';
import { InstanceRuns, instanceSource, submitInstances } from './instances.js';
import { panorama } from './probes.js';
import { skyMesh } from './sky.js';
import { Visibility } from './visibility.js';
import { TransformSync, ordinaryTransform } from './tree.js';
import { expandPrimitive, quads } from './primitives.js';
import { bakeShader, syncShade } from './shaders.js';
import {
  Material,
  BufferAttribute,
  Frustum,
  DynamicDrawUsage,
  LessEqualDepth,
  AdditiveBlending,
  ClampToEdgeWrapping,
  RepeatWrapping,
  MirroredRepeatWrapping,
  TangentSpaceNormalMap,
  NearestFilter,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  SRGBColorSpace,
  NoColorSpace,
  UVMapping,
  EquirectangularReflectionMapping,
  RGBAFormat,
  HalfFloatType,
  UnsignedByteType,
  Color,
  Matrix4,
  Vector2,
  Vector3,
  WebGLCoordinateSystem,
} from './three.core.js';
import { appendPose, hasPose, posedGeometry, restPose, skinStream, syncPose } from './skin.js';

const none = new Float32Array(0);
const noPixels = new Uint8Array(0);
const fail = (message) => {
  throw new Error('Tide3D: ' + message);
};
const version = (a) => a?.data?.version ?? a?.version;
const unchanged = (a, b) => a && a.length === b.length && a.every((x, i) => x === b[i]);

function pixels(map) {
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
const activeAO = (m) => (m.aoMapIntensity === 0 ? null : m.aoMap);
const aoPixels = new WeakMap();
function readAO(map, coords, amount) {
  let entry = aoPixels.get(map);
  if (!entry || entry.version !== map.version || entry.image !== map.image) {
    entry = { version: map.version, image: map.image, data: pixels(map) };
    aoPixels.set(map, entry);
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

// The GPU cache is weak. Track the batches that still own a revision, even
// when two versions are briefly resident during a multi-batch update.
class Images {
  #records = new WeakMap();
  #next = 0;
  points(backend, batch, packed, map, counters) {
    if (
      map &&
      (map.isCubeTexture || map.isCompressedTexture || map.isVideoTexture || map.channel !== 0)
    )
      fail('only ordinary 2D color maps on UV0 are supported');
    const source = map?.source ?? map;
    const record = source && this.#records.get(source);
    if (map && (!record?.refs || record.version !== source.version || record.image !== map.image)) {
      // First or changed image. Reuse the regular texture lifecycle.
      const { data, indices } = packed.take();
      counters.transferCalls++;
      counters.transferBytes += data.byteLength + indices.byteLength;
      this.upload(backend, batch, data, indices, map, counters);
    } else {
      packed.upload(batch.id, record?.id ?? 0);
      if (batch.image) batch.image.refs--;
      if (record) {
        record.refs++;
        counters.textureReuses++;
      }
      batch.image = record;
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
    const flags = mipFlags(
      map,
      !!backend.mip_base && !batch.surface && !batch.material.isPointsMaterial,
    );
    if (flags) {
      const levels = flags & 128 ? packMips(map) : pixels(map)[2];
      backend.upload(batch.id, data, indices, 0, 0, noPixels, 0);
      backend.mip_base(batch.id, map.image.width, map.image.height, flags, levels);
      if (batch.image) batch.image.refs--;
      batch.image = null;
      counters.geometryBytes += data.byteLength + indices.byteLength;
      counters.transferCalls++;
      counters.transferBytes += levels.byteLength;
      counters.textureBytes += levels.byteLength;
      counters.textureUploads++;
      return;
    }
    if (map?.image?.width && map.image.height) {
      const source = map.source ?? map;
      record = this.#records.get(source);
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
        this.#records.set(source, record);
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
      );
    } else
      backend.upload(batch.id, data, indices, ...(decoded ?? [0, 0, noPixels]), record?.id ?? 0);
    if (batch.image) batch.image.refs--;
    if (record) record.refs++;
    batch.image = record;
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
function fragmentAO(m, backend) {
  const map = activeAO(m);
  return map &&
    backend.pbr_ao &&
    m.isMeshStandardMaterial &&
    map.channel === 0 &&
    !map.mipmaps?.length
    ? map
    : null;
}
function writeTransform(dst, offset, map) {
  if (map.matrixAutoUpdate) map.updateMatrix();
  const e = map.matrix.elements;
  dst.set(
    [
      e[0],
      e[3],
      e[6],
      wrapMode(map.wrapS),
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
function generatedMips(map) {
  return (
    map.generateMipmaps &&
    !map.mipmaps?.length &&
    map.minFilter === LinearMipmapLinearFilter &&
    map.magFilter === LinearFilter
  );
}

class SurfaceImages {
  #records = new WeakMap();
  // The same Source may feed a linear ORM texture and an sRGB emissive
  // texture. They only share an allocation when the mip contents match.
  #linearMips = new WeakMap();
  #srgbMips = new WeakMap();
  #next = 0;

  release(backend, records, counters) {
    for (const record of records ?? []) {
      if (record && --record.refs === 0) {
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
    const maps = [m.roughnessMap, m.metalnessMap, m.normalMap, m.emissiveMap];
    const physical = extendedSurface(m);
    if (ao || physical) maps.push(ao);
    const params = new Float32Array(physical ? 108 : m.isMeshPhongMaterial ? 60 : ao ? 56 : 48);
    if (physical) {
      if (!backend.physical_maps) fail('physical surface requires an updated renderer');
      const transmitting = m.transmission > 0;
      maps.push(
        m.clearcoat > 0 ? m.clearcoatNormalMap : null,
        transmitting ? m.transmissionMap : null,
        transmitting && m.thickness > 0 ? m.thicknessMap : null,
        m.alphaMap,
      );
      if (maps[5]) m.clearcoatNormalScale.toArray(params, 92);
      params[94] = m.transmission;
      params[95] = m.ior;
      m.specularColor.toArray(params, 96);
      params[99] = m.specularIntensity;
      if (transmitting) {
        if (!(m.thickness >= 0 && m.attenuationDistance > 0) || m.dispersion)
          fail(
            'transmission needs nonnegative thickness, positive attenuationDistance and no dispersion',
          );
        m.attenuationColor.toArray(params, 100);
        params[103] = 1 / m.attenuationDistance;
        params[104] = m.thickness;
      }
      params[105] = Number(m.alphaMap?.magFilter === NearestFilter);
      if (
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
      if (m.specularMap) fail('MeshPhongMaterial.specularMap is unsupported');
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
          map.channel !== 0 ||
          map.isCubeTexture ||
          map.isCompressedTexture ||
          map.isVideoTexture ||
          map.isDataArrayTexture ||
          map.isData3DTexture ||
          map.isRenderTargetTexture ||
          (map.colorSpace !== NoColorSpace &&
            map.colorSpace !== LinearSRGBColorSpace &&
            !(i === 3 && map.colorSpace === SRGBColorSpace))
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
        const generate =
          (i === 3 || ((i === 5 || i === 2) && m.isMeshPhysicalMaterial && backend.pbr_mips)) &&
          generatedMips(map);
        if (i === 3) {
          params[44] = Number(map.magFilter === NearestFilter);
          params[45] = Number(map.colorSpace === SRGBColorSpace);
          if (map === m.map) {
            // Reuse the base sample (including the linear view for data textures).
            params[46] = generate ? 2 : 1;
            if (!generate) {
              records.push(null);
              continue;
            }
          }
        }
        writeTransform(params, i >= 5 ? 60 + (i - 5) * 8 : i === 4 ? 48 : 12 + i * 8, map);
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
        record.refs++;
        records.push(record);
      }
      if (!params.every(Number.isFinite))
        fail('expected finite surface transforms and normalScale');
      if (records[0] && maps[0] === maps[1]) params[2] = 1;
      counters.surfaceBatches++;
      if (unchanged(batch.surfaceParams, params) && unchanged(batch.surfaceRecords, records)) {
        this.release(backend, records, counters);
        return;
      }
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
      this.release(backend, records, counters);
      throw error;
    }
    this.release(backend, batch.surfaceRecords, counters);
    batch.surfaceRecords = records;
    batch.surfaceParams = params;
  }
}

function channel(v, max) {
  if (!Number.isFinite(v)) fail('vertex colors must be finite');
  return Math.round(Math.max(0, Math.min(1, v)) * max);
}

// Sectors can share one giant position stream but reference just a few
// triangles. Compact sparse index sets before interleaving attributes.
function remap(ix, start, count, size, compact = true) {
  const indices = new Uint32Array(count);
  const sparse = compact && count < size;
  const local = sparse ? new Map() : null;
  const vertices = sparse ? [] : null;
  for (let k = 0; k < count; k++) {
    const i = ix ? ix.getX(start + k) : start + k;
    if (!Number.isInteger(i) || i < 0 || i >= size) fail('invalid vertex index');
    if (!local) indices[k] = i;
    else {
      let mapped = local.get(i);
      if (mapped === undefined) {
        mapped = vertices.length;
        vertices.push(i);
        local.set(i, mapped);
      }
      indices[k] = mapped;
    }
  }
  return { indices, vertices };
}

function plain(a) {
  return (
    !a.normalized &&
    !a.isInterleavedBufferAttribute &&
    a.getX === BufferAttribute.prototype.getX &&
    a.getY === BufferAttribute.prototype.getY &&
    a.getZ === BufferAttribute.prototype.getZ &&
    a.array.length === a.itemSize * a.count
  );
}

function indexRange(ix, start, count, size) {
  if (
    (ix.array instanceof Uint32Array ||
      ix.array instanceof Uint16Array ||
      ix.array instanceof Uint8Array) &&
    plain(ix) &&
    !ix.normalized &&
    ix.itemSize === 1 &&
    !ix.isInterleavedBufferAttribute
  ) {
    const a = ix.array.subarray(start, start + count);
    return a instanceof Uint32Array ? a : new Uint32Array(a);
  }
  return remap(ix, start, count, size, false).indices;
}

function geometry(backend, batch, mesh, material, start, count, images, counters) {
  let g = batch.source;
  if (mesh[quads]) return images.points(backend, batch, mesh[quads], material.map, counters);
  const map = material.map,
    mapped =
      map ||
      (batch.surface &&
        (material.roughnessMap ||
          material.metalnessMap ||
          material.normalMap ||
          material.emissiveMap ||
          material.alphaMap ||
          (material.clearcoat > 0 && material.clearcoatNormalMap) ||
          (material.transmission > 0 &&
            (material.transmissionMap || (material.thickness > 0 && material.thicknessMap))) ||
          fragmentAO(material, backend))),
    ix = g.index;
  let { position: p, normal: n, uv } = g.attributes;
  const rgb = material.vertexColors ? g.attributes.color : undefined;
  if (rgb && (![3, 4].includes(rgb.itemSize) || rgb.count !== p.count))
    fail('expected RGB vertex colors matching position count');
  if (map?.matrixAutoUpdate && !batch.surface) map.updateMatrix();
  const ao = fragmentAO(material, backend) ? null : activeAO(material);
  const aoUV = ao && g.attributes[ao.channel ? 'uv' + ao.channel : 'uv'];
  if (ao?.matrixAutoUpdate) ao.updateMatrix();
  // Frequently rewritten triangle lists retain a stable vertex addressing
  // scheme. Sparse static ranges still benefit from compact vertex remapping.
  const dynamic =
    ix?.usage === DynamicDrawUsage &&
    backend.update_indices &&
    p.count <= 1048576 &&
    !!n &&
    !hasPose(mesh);
  const stamp = [
    p,
    version(p),
    n,
    version(n),
    uv,
    version(uv),
    !!mapped,
    rgb,
    version(rgb),
    batch.hdr,
    batch.shade?.stamp,
    ix,
    dynamic ? 'dynamic' : version(ix),
    dynamic ? 0 : start,
    dynamic ? 0 : count,
    map,
    map?.version,
    map?.source?.version,
    map
      ? mipFlags(map, !!backend.mip_base && !batch.surface && !batch.material.isPointsMaterial)
      : 0,
    map?.image,
    batch.surface ? false : map?.flipY,
    ...(batch.surface ? [] : map?.matrix.elements || []),
    ao,
    ao?.version,
    aoUV,
    version(aoUV),
    material.aoMapIntensity,
    ao?.flipY,
    ...(ao?.matrix.elements || []),
  ];
  const gpuSkin = skinStream(mesh, backend, material, stamp, version);
  if (!gpuSkin && hasPose(mesh)) appendPose(mesh, stamp, version);
  if (unchanged(batch.geometry, stamp)) {
    syncShade(backend, batch, counters);
    if (gpuSkin) syncPose(mesh, batch, backend, counters);
    if (
      dynamic &&
      (batch.indexVersion !== version(ix) ||
        batch.indexStart !== start ||
        batch.triangles !== count / 3)
    ) {
      const indices = indexRange(ix, start, count, p.count);
      backend.update_indices(batch.id, indices);
      batch.indexVersion = version(ix);
      batch.indexStart = start;
      batch.triangles = count / 3;
      counters.indexUpdates++;
      counters.indexBytes += indices.byteLength;
      counters.geometryBytes += indices.byteLength;
      counters.transferCalls++;
    }
    return false;
  }
  if (
    p.itemSize !== 3 ||
    (n && (n.itemSize !== 3 || n.count !== p.count)) ||
    (uv && (uv.itemSize !== 2 || uv.count !== p.count)) ||
    (ao && (!aoUV || aoUV.itemSize !== 2 || aoUV.count !== p.count))
  )
    fail('invalid position, normal or UV attribute');
  // glTF COLOR_0 may be RGBA even when every alpha is 1. Validate on
  // attribute edits and use the stride-aware JS packer for four components.
  if (rgb?.itemSize === 4)
    for (let i = 0; i < rgb.count; i++) {
      if (rgb.getW(i) !== 1) fail('non-opaque RGBA vertex alpha is unsupported');
    }
  if (mapped && !uv) fail('mapped materials need UVs');
  if (
    map &&
    (map.isCubeTexture || map.isCompressedTexture || map.isVideoTexture || map.channel !== 0)
  )
    fail('only ordinary 2D color maps on UV0 are supported');
  if (!gpuSkin && hasPose(mesh)) {
    g = posedGeometry(mesh, batch);
    p = g.attributes.position;
    n = g.attributes.normal;
  }
  // Keep special attribute getters, texture transforms and animated streams
  // on the general path. The native adapter returns owned packed arrays.
  if (
    backend.packVertices &&
    rgb?.itemSize !== 4 &&
    !batch.shade &&
    !mapped &&
    !ao &&
    !hasPose(mesh) &&
    (n || material.isMeshBasicMaterial) &&
    ix &&
    ix.itemSize === 1 &&
    plain(ix) &&
    (ix.array instanceof Uint32Array ||
      ix.array instanceof Uint16Array ||
      ix.array instanceof Uint8Array) &&
    p.count >= 128 &&
    p.count <= 1048576 &&
    count <= 6291456 &&
    [p, n, rgb, uv].every((a) => !a || (plain(a) && a.array instanceof Float32Array))
  ) {
    const packed = backend.packVertices(
      p.array,
      n?.array ?? none,
      rgb?.array ?? none,
      uv?.array ?? none,
      indexRange(ix, start, count, p.count),
      !dynamic && count < p.count,
      !!batch.hdr,
    );
    const actual = packed.data.length / 8;
    counters.verticesSaved += p.count - actual;
    counters.packedVertices += actual;
    counters.packedBatches++;
    images.upload(backend, batch, packed.data, packed.indices, map, counters);
    batch.state = null;
    batch.palette = null;
    batch.geometry = stamp;
    batch.indexVersion = version(ix);
    batch.indexStart = start;
    batch.triangles = count / 3;
    return true;
  }
  const { indices, vertices } = remap(ix, start, count, p.count, !dynamic);
  let normals = n;
  if (!n && !material.isMeshBasicMaterial) {
    const copy = g.clone();
    copy.computeVertexNormals();
    normals = copy.attributes.normal;
  }
  const size = vertices?.length ?? p.count;
  counters.verticesSaved += p.count - size;
  const data = new Float32Array(size * 8),
    coord = new Vector2();
  const sample = ao && readAO(ao, aoUV, material.aoMapIntensity);
  for (let k = 0; k < size; k++) {
    const i = vertices ? vertices[k] : k;
    const o = k * 8;
    data[o] = p.getX(i);
    data[o + 1] = p.getY(i);
    data[o + 2] = p.getZ(i);
    if (normals) {
      data[o + 3] = normals.getX(i);
      data[o + 4] = normals.getY(i);
      data[o + 5] = normals.getZ(i);
    }
    if (!data[o + 3] && !data[o + 4] && !data[o + 5]) data[o + 5] = 1;
    if (batch.shade) continue;
    if (rgb || sample) {
      const gain = (sample ? sample(i) : 1) * (batch.hdr ? 0.25 : 1);
      const max = mapped ? 255 : 65535;
      const r = channel((rgb ? rgb.getX(i) : 1) * gain, max);
      const green = channel((rgb ? rgb.getY(i) : 1) * gain, max);
      const b = channel((rgb ? rgb.getZ(i) : 1) * gain, max);
      if (!mapped) {
        data[o + 6] = r | ((b & 255) << 16);
        data[o + 7] = green | ((b >> 8) << 16);
        continue;
      }
      // Keep the 32-byte stride. Signed hemisphere and XY reconstruct
      // a unit normal, leaving one exact 24-bit lane for linear RGB8.
      const x = data[o + 3],
        y = data[o + 4],
        z = data[o + 5],
        length = Math.hypot(x, y, z);
      data[o + 3] = x / length + (z < 0 ? -4 : 4);
      data[o + 4] = y / length;
      data[o + 5] = r | (green << 8) | (b << 16);
    }
    if (uv) {
      coord.fromBufferAttribute(uv, i);
      if (map && !batch.surface) coord.applyMatrix3(map.matrix);
      data[o + 6] = coord.x;
      data[o + 7] = !batch.surface && map?.flipY ? 1 - coord.y : coord.y;
    }
  }
  try {
    images.upload(backend, batch, data, indices, map, counters);
  } catch (e) {
    batch.geometry = null;
    if (map?.mipmaps?.length) fail(describeMaterial(mesh, material, 0) + 'map: ' + e.message);
    throw e;
  }
  if (syncShade(backend, batch, counters, data, vertices) === false) {
    // Backend storage limits can be smaller than the source geometry. Reuse
    // the original interpreter if the compute path cannot bind this mesh.
    const cpu = bakeShader(mesh, batch.shade.material, batch.shade.camera, pixels);
    if (cpu.reason) fail(cpu.reason);
    counters.bakedShaders++;
    if (cpu.updated) counters.shaderUpdates++;
    batch.shade = null;
    batch.geometry = null;
    batch.source = cpu.geometry;
    return geometry(backend, batch, mesh, material, start, count, images, counters);
  }
  batch.state = null;
  if (gpuSkin) syncPose(mesh, batch, backend, counters, restPose(mesh, data, vertices));
  else batch.palette = null;
  batch.geometry = stamp;
  batch.indexVersion = version(ix);
  batch.indexStart = start;
  batch.triangles = count / 3;
  return true;
}
function sameMatrix(saved, offset, matrix) {
  if (matrix.length !== 16) return false;
  for (let i = 0; i < 16; i++) if (saved[offset + i] !== matrix[i]) return false;
  return true;
}
function sync(backend, batch, slot, counters) {
  const mesh = batch.objects[0];
  if (mesh.isInstancedMesh) {
    const { count, instanceMatrix: m, instanceColor: c, matrixWorld: world } = mesh;
    if (!Number.isSafeInteger(count) || count < 0 || count > m.count || (c && c.count < count))
      fail('InstancedMesh.count exceeds buffer capacity');
    const matrix = world.__tideMatrixStorage ?? world.elements;
    const source = mesh[instanceSource];
    if (source) {
      if (
        c ||
        mesh.morphTexture ||
        source.matrix !== m ||
        source.version !== m.version ||
        source.array !== m.array ||
        source.count !== count ||
        mesh.frustumCulled
      )
        fail('The bound instance source owns the instance attributes, count and culling');
      return submitInstances(source, backend, batch, slot, counters, matrix);
    }
    // The renderer owns the last accepted world matrices and packed tints.
    // Reuse a channel only for the same layout, slot and parent transform.
    const layout = [mesh, slot, count, m, m.array, c, c?.array, ...matrix];
    const previous = unchanged(batch.state?.layout, layout) ? batch.state : null;
    const moved = !previous || previous.matrixVersion !== m.version;
    const tinted = !previous || previous.colorVersion !== c?.version;
    if (!moved && !tinted) return 0;
    const partial = count > 0 && c && moved !== tinted && backend.sync_channel;
    const transforms = !partial || moved ? m.array.subarray(0, count * 16) : none;
    const colors = c && (!partial || tinted) ? c.array.subarray(0, count * 3) : none;
    const parent = partial ? (moved ? Float32Array.from(matrix) : none) : matrix;
    counters.transferCalls++;
    counters.transferBytes += 4 * (parent.length + transforms.length + colors.length);
    const bytes = partial
      ? backend.sync_channel(batch.id, parent, transforms, colors)
      : backend.sync(batch.id, slot, parent, transforms, colors);
    batch.state = { layout, matrixVersion: m.version, colorVersion: c?.version };
    return bytes;
  }
  const length = batch.objects.length * 16;
  let changed = batch.state !== slot || batch.matrices?.length !== length;
  if (batch.matrices?.length !== length) batch.matrices = new Float32Array(length);
  if (batch.colors?.length !== batch.objects.length * 3)
    batch.colors = new Float32Array(batch.objects.length * 3);
  let j = 0,
    k = 0;
  for (const object of batch.objects) {
    const color = batch.white ? white : (batch.override ?? object.material).color;
    for (const component of [color.r, color.g, color.b]) {
      const value = Math.fround(component);
      if (batch.colors[k] !== value) changed = true;
      batch.colors[k++] = value;
    }
    const elements = object.matrixWorld.__tideMatrixStorage ?? object.matrixWorld.elements;
    for (let i = 0; i < 16; i++) {
      const v = Math.fround(elements[i]);
      if (batch.matrices[j] !== v) changed = true;
      batch.matrices[j++] = v;
    }
  }
  if (!changed) return 0;
  batch.state = null;
  counters.transferCalls++;
  counters.transferBytes += batch.matrices.byteLength + batch.colors.byteLength;
  const bytes = backend.sync(batch.id, slot, none, batch.matrices, batch.colors);
  batch.state = slot;
  return bytes;
}

const byte = (x) => Math.round(Math.max(0, Math.min(x, 1)) * 255);
const white = new Color(0xffffff);
const colorHex = Color.prototype.getHex;

function sharedProbe(m, scene, backend) {
  const map = m.envMap;
  return !!(
    backend.physical_maps &&
    m.isMeshStandardMaterial &&
    map &&
    (map === scene.environment ||
      (!scene.environment && (map === scene.background || map.userData?.tideProbe === true)))
  );
}
function extendedSurface(m) {
  return (
    m.isMeshPhysicalMaterial &&
    !!(
      m.transmission !== 0 ||
      m.alphaMap ||
      (m.clearcoat > 0 && m.clearcoatNormalMap) ||
      m.ior !== 1.5 ||
      m.specularIntensity !== 1 ||
      !m.specularColor.equals(white)
    )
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
    if ((!generate && mask.magFilter !== mask.minFilter) || mask.anisotropy > 1)
      return 'emissiveMap needs matching minFilter and magFilter and anisotropy = 1.';
  }
  if (activeAO(m) && !fragmentAO(m, backend))
    return "aoMap requires a standard material, UV0 and an occlusion-capable backend. Bake it or explicitly set shaderPolicy = 'legacy'.";
  if (!m.isMeshPhysicalMaterial) return;
  let unsupported;
  if (m.transmission && !backend.physical_maps) unsupported = 'transmission';
  else if (m.alphaMap && !backend.physical_maps) unsupported = 'alphaMap';
  else if (m.sheen) unsupported = 'sheen';
  else if (m.iridescence) unsupported = 'iridescence';
  else if (m.anisotropy) unsupported = 'anisotropy';
  else if (m.metalness !== 1 || m.metalnessMap) {
    if (m.ior !== 1.5 && !backend.physical_maps) unsupported = 'ior';
    else if (m.specularIntensity !== 1 && !backend.physical_maps) unsupported = 'specularIntensity';
    else if (!m.specularColor.equals(white) && !backend.physical_maps)
      unsupported = 'specularColor';
    else if (m.specularIntensityMap) unsupported = 'specularIntensityMap';
    else if (m.specularColorMap) unsupported = 'specularColorMap';
  }
  if (unsupported)
    return unsupported + ' is unsupported. Restore its default or use ShaderMaterial.';
  if (m.clearcoat > 0) {
    if (m.clearcoatMap) unsupported = 'clearcoatMap';
    else if (m.clearcoatRoughnessMap && m.clearcoatRoughness > 0)
      unsupported = 'clearcoatRoughnessMap';
    else if (m.clearcoatNormalMap && !backend.physical_maps) unsupported = 'clearcoatNormalMap';
    if (unsupported)
      return unsupported + ' is not sampled. Use scalar clearcoat and clearcoatRoughness.';
    if (!backend.pbr_maps || !backend.pbr_image)
      return 'clearcoat requires a PBR-capable backend. Update the backend or set clearcoat to 0.';
  }
}

function describeMaterial(object, m, target) {
  const location = target ? 'target ' + target : 'canvas';
  return `${m.type} ${m.name || '#' + m.id} on ${object.name || '#' + object.id} (${location}): `;
}

// Reading the factors every pass is intentional. three.js does not increment
// material.version on basic edits such as roughness, opacity or color.set().
function materialRow(m, perBatch, hdr, farDepth, flagsForMesh, exposure, old) {
  if (
    m.wireframe ||
    (m.envMap && m.reflectivity !== 0 && !m.isMeshStandardMaterial) ||
    (m.alphaMap && !m.isMeshPhysicalMaterial) ||
    m.displacementMap
  )
    fail('unsupported material flags or maps on ' + m.type);
  let kind;
  if (m.isMeshBasicMaterial) kind = 0;
  else if (m.isMeshLambertMaterial) kind = 1;
  else if (m.isMeshToonMaterial) kind = 2;
  else if (m.isMeshPhongMaterial || (m.isMeshStandardMaterial && !m.iridescence && !m.sheen))
    kind = 3;
  else fail('unsupported material ' + m.type);
  const rough = m.roughness ?? (m.isMeshPhongMaterial ? Math.sqrt(2 / (m.shininess + 2)) : 1);
  const base = perBatch ? m.color : white;
  // Pack flags into one exactly representable 24-bit integer. The low
  // five bits encode lighting model, shadow participation and vertex tint.
  const flags =
    kind |
    flagsForMesh |
    (m.transparent ? 32 : 0) |
    (m.depthWrite === false ? 64 : 0) |
    (m.depthTest === false ? 128 : 0) |
    ((255 - byte(m.opacity)) << 8) |
    (byte(m.alphaTest ?? 0) << 16);
  // Integral multiples of two keep metallic = 1 unambiguous.
  const switches =
    (m.fog === false ? 2 : 0) |
    (farDepth ? 4 : 0) |
    (m.transparent && m.blending === AdditiveBlending ? 8 : 0) |
    (m.emissiveMap && m.emissiveMap === m.map ? 16 : 0) |
    (m.map?.wrapS === ClampToEdgeWrapping ? 32 : 0) |
    (m.map?.wrapT === ClampToEdgeWrapping ? 64 : 0) |
    (m.polygonOffset && (m.polygonOffsetFactor < 0 || m.polygonOffsetUnits < 0) ? 128 : 0) |
    (hdr ? 512 : 0);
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
  return { row, style: row.join(','), pass: 0, slot: -1 };
}
function clipMatrix(camera) {
  // Convert OpenGL clip depth to WebGPU only once, preserving camera roll,
  // off-axis matrices, orthographic cameras and custom view offsets.
  const clip = new Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  ).elements;
  if (camera.coordinateSystem === WebGLCoordinateSystem)
    for (let i = 2; i < 16; i += 4) clip[i] = (clip[i] + clip[i + 1]) * 0.5;
  return clip;
}

// Select from this camera's visible lights before assigning the single sun
// slot. Keep traversal order for all fills and never reorder the public tree.
function selectLights(lights, shadows) {
  let sun, projector;
  let localCount = 0;
  for (const light of lights) {
    const casts = shadows && light.castShadow;
    if (light.isDirectionalLight) {
      if (sun) localCount++;
      if (!sun || casts) sun = light;
      if (!casts) continue;
    } else if (light.isSpotLight) {
      localCount++;
      if (!casts && !light.map) continue;
    } else {
      if (light.isPointLight) localCount++;
      continue;
    }
    if (projector) {
      const reason =
        projector.isDirectionalLight && light.isDirectionalLight
          ? 'only one directional light can cast shadows with castShadow enabled'
          : 'only one spotlight projection or directional shadow camera is supported';
      const label = (l) => l.name || '#' + l.id;
      fail(`${reason} (conflict between ${label(projector)} and ${label(light)})`);
    }
    projector = light;
  }
  if (localCount > 8)
    fail(
      `use at most 8 PointLight, SpotLight and additional directional lights combined (got ${localCount})`,
    );
  return { sun, projector, caster: shadows && projector?.castShadow ? projector : null };
}

// Engine-only reads must not expose a mutable Matrix4 array to application
// code. Exposure permanently switches its owner to per-frame matrix checks.
function lightPosition(object, fast) {
  const data = fast && object.matrixWorld.__tideMatrixStorage;
  return data
    ? new Vector3().fromArray(data, 12)
    : new Vector3().setFromMatrixPosition(object.matrixWorld);
}
function intersects(frustum, object, fast) {
  const data = fast && object.matrixWorld.__tideMatrixStorage;
  if (
    !data ||
    object.boundingSphere !== undefined ||
    frustum.intersectsObject !== Frustum.prototype.intersectsObject
  )
    return frustum.intersectsObject(object);
  // Frustum uses only geometry and matrixWorld in this branch. Pass a
  // private copy on extraction, never the host's mutable transform storage.
  return frustum.intersectsObject({
    geometry: object.geometry,
    matrixWorld: new Matrix4().fromArray(data),
  });
}
function viewData(scene, camera, background, lights, sun, caster, fast) {
  const clip = clipMatrix(camera);
  const eye = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fog = scene.fog;
  if (
    (scene.background && !scene.background.isColor && !scene.background.isTexture) ||
    (fog && !fog.isFog && !fog.isFogExp2)
  )
    fail('only solid or equirectangular backgrounds, Fog and FogExp2 are supported');
  if (fog?.isFogExp2 && (!Number.isFinite(fog.density) || fog.density < 0))
    fail('FogExp2 density must be finite and nonnegative');
  if (fog?.isFog && !(fog.far > 0)) fail('Fog far must be positive');
  const data = [
    ...clip,
    eye.x,
    eye.y,
    eye.z,
    scene.background?.getHex?.() ?? background,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    -1,
    fog?.color.getHex() ?? 0,
    // Keep the three-float fog record. A far tag of -1 selects density.
    fog?.isFogExp2 ? fog.density : (fog?.near ?? 0),
    fog?.isFogExp2 ? -1 : (fog?.far ?? 0),
  ];
  // Directional shadow map size, depth bias, normal bias, intensity, then
  // the light camera's world-to-clip matrix and optional orthographic view.
  data.push(...new Array(20).fill(0));
  const ortho = new Vector3();
  if (camera.isOrthographicCamera) ortho.setFromMatrixColumn(camera.matrixWorld, 2).normalize();
  data.push(ortho.x, ortho.y, ortho.z);
  const ambient = new Color(0);
  let hemi = false;
  for (const light of lights) {
    const color = light.color.getHex(),
      intensity = light.intensity;
    const pos = lightPosition(light, fast);
    if (light.isAmbientLight) ambient.add(light.color.clone().multiplyScalar(intensity));
    else if (light.isDirectionalLight) {
      if (light.target.parent === null && light.target.matrixWorldAutoUpdate)
        light.target.updateMatrixWorld();
      const d = pos.sub(lightPosition(light.target, fast)).normalize();
      if (!d.lengthSq()) fail('directional light coincides with target');
      if (light !== sun) {
        // -2 selects an unshadowed, distant constant source in the bridge.
        data.push(color, intensity, d.x, d.y, d.z, -2);
        continue;
      }
      data.splice(22, 5, color, intensity, d.x, d.y, d.z);
      if (light === caster) {
        const shadow = light.shadow;
        const { x, y } = shadow.mapSize;
        if (x !== y || !Number.isSafeInteger(x) || x < 1)
          fail('expected a positive square shadow map');
        shadow.camera.updateProjectionMatrix();
        shadow.updateMatrices(light);
        data.splice(
          33,
          20,
          x,
          shadow.bias,
          shadow.normalBias,
          shadow.intensity,
          ...clipMatrix(shadow.camera),
        );
      }
    } else if (light.isHemisphereLight) {
      if (hemi || pos.y <= 0 || pos.x !== 0 || pos.z !== 0) fail('use one +Y hemisphere light');
      hemi = true;
      data.splice(27, 3, color, light.groundColor.getHex(), intensity);
    } else if (light.isSpotLight) {
      const { distance, angle, penumbra, decay, target } = light;
      if (!(angle > 0 && angle <= Math.PI / 2)) fail('SpotLight.angle must be in (0, PI/2]');
      if (!(penumbra >= 0 && penumbra <= 1)) fail('SpotLight.penumbra must be in [0, 1]');
      if (![intensity, distance, decay].every((n) => Number.isFinite(n) && n >= 0))
        fail('SpotLight intensity, distance and decay must be finite and nonnegative');
      if (!target?.isObject3D) fail('SpotLight.target must be an Object3D');
      if (target.parent === null && target.matrixWorldAutoUpdate) target.updateMatrixWorld();
      const aim = lightPosition(target, fast);
      if (pos.equals(aim) || !Number.isFinite(pos.distanceToSquared(aim)))
        fail('SpotLight needs a finite position and distinct finite target');
      const projected = light.map?.image?.width && light.map.image.height;
      const casts = light === caster;
      if (projected || casts) {
        const shadow = light.shadow;
        const { x, y } = shadow.mapSize;
        if (x !== y || !Number.isSafeInteger(x) || x < 1)
          fail('SpotLight.castShadow needs a positive square map');
        shadow.updateMatrices(light);
        const mode = projected ? (light.map.flipY ? 1 : 2) : 0;
        const size = casts ? Math.min(x, 2048) : 0;
        data.splice(
          33,
          20,
          -(4096 * mode + size),
          shadow.bias,
          shadow.normalBias,
          casts ? shadow.intensity : 0,
          ...clipMatrix(shadow.camera),
        );
      }
      // Negative -(rgb+1) tags two six-word rows. Even white is exact in f32.
      data.push(-1 - color, intensity, pos.x, pos.y, pos.z, distance);
      data.push(aim.x, aim.y, aim.z, angle, penumbra, decay);
    } else if (light.isPointLight) {
      if (light.distance < 0) fail('PointLight.distance must be nonnegative');
      if (light.decay !== 2) fail('only inverse-square point lights are supported');
      data.push(color, intensity, pos.x, pos.y, pos.z, light.distance);
    } else fail('unsupported light ' + light.type);
  }
  const strength = Math.max(ambient.r, ambient.g, ambient.b);
  if (strength > 0) {
    data[20] = ambient.multiplyScalar(1 / strength).getHex();
    data[21] = strength;
  }
  return data;
}

// Most material edits bypass Material.version. Keep the fast path to
// texture-free basic, Lambert and standard materials.
function untextured(m) {
  return !(
    m.map ||
    m.envMap ||
    m.alphaMap ||
    m.aoMap ||
    m.displacementMap ||
    m.emissiveMap ||
    m.lightMap ||
    m.normalMap ||
    m.bumpMap ||
    m.roughnessMap ||
    m.metalnessMap ||
    m.specularMap
  );
}
const spatialInputs = [
  'matrixAutoUpdate',
  'matrixWorldAutoUpdate',
  'matrixWorldNeedsUpdate',
  'matrix',
  'matrixWorld',
  'pivot',
  'updateMatrix',
  'updateMatrixWorld',
  'traverseVisible',
];
const lightInputs = [
  'color',
  'groundColor',
  'intensity',
  'angle',
  'penumbra',
  'distance',
  'decay',
  'target',
  'castShadow',
  'map',
];
const channels = ['position', 'normal', 'color', 'uv'];
const rgb = ['r', 'g', 'b'];
const xyz = ['x', 'y', 'z'];

// Only the native transform owner can guarantee hierarchy/pose invalidation.
// Enrol ordinary, writable THREE data fields after extraction succeeds. Shared
// objects fan out writes to all live views; the token never points at a scene.
const subscriptions = new WeakMap();
function observe(object, keys, token, releases) {
  // EventDispatcher creates _listeners lazily, even on a sealed material.
  if (!Object.isExtensible(object)) return [...keys];
  let entry = subscriptions.get(object);
  if (!entry) {
    const users = new Set();
    const invalidate = () => {
      for (const view of users) view.dirty = true;
    };
    entry = { users, invalidate, properties: new Map() };
    subscriptions.set(object, entry);
    object.addEventListener?.('dispose', invalidate);
  }
  const { users, invalidate, properties } = entry;
  users.add(token);
  releases.push(() => {
    if (!users.delete(token) || users.size) return;
    subscriptions.delete(object);
    object.removeEventListener?.('dispose', invalidate);
    for (const [key, { get, original }] of properties) {
      const field = Object.getOwnPropertyDescriptor(object, key);
      // Never undo a user's deliberate redefinition or deletion.
      if (field?.configurable && field.get === get) Object.defineProperty(object, key, original);
    }
  });
  const poll = [];
  for (const key of keys) {
    const original = Object.getOwnPropertyDescriptor(object, key);
    const existing = properties.get(key);
    if (existing && existing.get === original?.get) continue;
    // Absent fields, inherited properties and accessors retain their exact
    // semantics. A short residual list is cheaper than emulating them.
    if (!original?.writable || !original.configurable || !original.enumerable) {
      poll.push(key);
      continue;
    }
    const get = () => original.value;
    Object.defineProperty(object, key, {
      configurable: true,
      enumerable: true,
      get,
      set(value) {
        // Assignment through a derived object normally creates a data field
        // on the receiver. Never write through to the shared prototype.
        if (this !== object) {
          Object.defineProperty(this, key, { ...original, value });
          return;
        }
        if (!Object.isExtensible(object) && Object.isFrozen(object))
          throw new TypeError('Cannot assign to frozen property ' + key);
        if (Object.is(original.value, value)) return;
        original.value = value;
        invalidate();
      },
    });
    properties.set(key, { get, original });
  }
  return poll;
}

const attributeInputs = ['version', 'array', 'itemSize', 'count', 'normalized', 'usage'];
const materialInputs = [
  'version',
  'visible',
  'color',
  'emissive',
  'emissiveIntensity',
  'opacity',
  'transparent',
  'alphaTest',
  'depthTest',
  'depthWrite',
  'depthFunc',
  'blending',
  'polygonOffset',
  'polygonOffsetFactor',
  'polygonOffsetUnits',
  'side',
  'vertexColors',
  'roughness',
  'metalness',
  'fog',
  'wireframe',
  'toneMapped',
  'onBeforeCompile',
  'map',
  'envMap',
  'alphaMap',
  'aoMap',
  'displacementMap',
  'emissiveMap',
  'lightMap',
  'normalMap',
  'bumpMap',
  'roughnessMap',
  'metalnessMap',
  'specularMap',
];
const meshInputs = [
  'material',
  'geometry',
  'frustumCulled',
  'castShadow',
  'receiveShadow',
  'count',
  'instanceMatrix',
  'instanceColor',
  'morphTexture',
  'morphTargetInfluences',
];

// Build flat checks only after a successful extraction. Check public values
// without reading instance or vertex payloads. A direct field read is cheaper
// in QuickJS than walking a list of property names for every mesh and attribute.
function sceneGuard(scene, transforms, shadows) {
  if (scene.parent || scene.environment || (scene.background && !scene.background.isColor))
    return null;
  const checks = [],
    fields = [],
    arrays = [],
    order = [],
    resources = new Set(),
    nodes = new Set(),
    targets = [];
  const events = transforms && globalThis.__tideRetainedScan !== true ? new Map() : null;
  const poll = (o, keys) => {
    if (o)
      fields.push(
        o,
        keys,
        keys.map((k) => o[k]),
      );
  };
  const watch = (o, keys) => {
    if (!events) return poll(o, keys);
    if (!o) return;
    let set = events.get(o);
    if (!set) events.set(o, (set = new Set()));
    for (const key of keys) set.add(key);
  };
  const array = (a) => arrays.push(a, a.slice());
  function transform(o) {
    if (!ordinaryTransform(o)) return false;
    if (transforms?.owns(o)) return true;
    poll(o, spatialInputs);
    poll(o.position, xyz);
    poll(o.scale, xyz);
    poll(o.quaternion, ['x', 'y', 'z', 'w']);
    for (const m of [o.matrix, o.matrixWorld]) {
      // Avoid triggering exposure of private QuickJS matrix storage.
      const storage = m.__tideMatrixStorage ? '__tideMatrixStorage' : 'elements';
      poll(m, [storage]);
      array(m[storage]);
    }
    return true;
  }
  function attribute(a) {
    if (!a || resources.has(a)) return true;
    if (!a.isBufferAttribute || a.isInterleavedBufferAttribute) return false;
    resources.add(a);
    if (events) {
      watch(a, attributeInputs);
      return true;
    }
    const { array, version, itemSize, count, normalized, usage } = a;
    checks.push(
      () =>
        a.version === version &&
        a.array === array &&
        a.itemSize === itemSize &&
        a.count === count &&
        a.normalized === normalized &&
        a.usage === usage,
    );
    return true;
  }
  function material(m) {
    if (resources.has(m)) return true;
    if (
      !(m?.isMeshBasicMaterial || m?.isMeshLambertMaterial || m?.isMeshStandardMaterial) ||
      m.isMeshPhysicalMaterial ||
      !untextured(m)
    )
      return false;
    resources.add(m);
    if (events) {
      watch(m, materialInputs);
      watch(m.color, rgb);
      watch(m.emissive, rgb);
      return true;
    }
    const {
      version,
      visible,
      color,
      emissive,
      emissiveIntensity,
      opacity,
      transparent,
      alphaTest,
      depthTest,
      depthWrite,
      depthFunc,
      blending,
      polygonOffset,
      polygonOffsetFactor,
      polygonOffsetUnits,
      side,
      vertexColors,
      roughness,
      metalness,
      fog,
      wireframe,
      toneMapped,
      onBeforeCompile,
    } = m;
    checks.push(
      () =>
        m.version === version &&
        m.visible === visible &&
        m.color === color &&
        m.emissive === emissive &&
        m.emissiveIntensity === emissiveIntensity &&
        m.opacity === opacity &&
        m.transparent === transparent &&
        m.alphaTest === alphaTest &&
        m.depthTest === depthTest &&
        m.depthWrite === depthWrite &&
        m.depthFunc === depthFunc &&
        m.blending === blending &&
        m.polygonOffset === polygonOffset &&
        m.polygonOffsetFactor === polygonOffsetFactor &&
        m.polygonOffsetUnits === polygonOffsetUnits &&
        m.side === side &&
        m.vertexColors === vertexColors &&
        m.roughness === roughness &&
        m.metalness === metalness &&
        m.fog === fog &&
        m.wireframe === wireframe &&
        m.toneMapped === toneMapped &&
        m.onBeforeCompile === onBeforeCompile &&
        untextured(m),
    );
    watch(m.color, rgb);
    watch(m.emissive, rgb);
    return true;
  }
  function geometry(g) {
    if (resources.has(g)) return true;
    if (!g?.isBufferGeometry || !attribute(g.index)) return false;
    resources.add(g);
    const { index, attributes, drawRange } = g,
      { position, normal, color, uv } = attributes,
      { start, count } = drawRange;
    if (events) {
      watch(g, ['index', 'attributes', 'drawRange']);
      watch(drawRange, ['start', 'count']);
      // deleteAttribute() removes dictionary keys without invoking setters.
      checks.push(
        () =>
          attributes.position === position &&
          attributes.normal === normal &&
          attributes.color === color &&
          attributes.uv === uv,
      );
    } else
      checks.push(
        () =>
          g.index === index &&
          g.attributes === attributes &&
          g.drawRange === drawRange &&
          attributes.position === position &&
          attributes.normal === normal &&
          attributes.color === color &&
          attributes.uv === uv &&
          drawRange.start === start &&
          drawRange.count === count,
      );
    return channels.every((k) => attribute(g.attributes[k]));
  }
  function visit(o) {
    if (nodes.has(o) || !transform(o)) return false;
    nodes.add(o);
    const { parent, children, visible, layers } = o,
      mask = layers.mask;
    if (events && transforms.owns(o)) {
      watch(o, ['layers']);
      watch(layers, ['mask']);
    } else
      checks.push(
        () =>
          o.parent === parent &&
          o.children === children &&
          o.visible === visible &&
          o.layers === layers &&
          layers.mask === mask,
      );
    order.push(children, children.slice());
    // The native owner still invalidates hidden descendants' transform edits.
    // On the Web those transforms need explicit checks, even while hidden.
    if (visible === false) return transforms?.owns(o) || children.every(visit);
    if (o.isLight) {
      if ((shadows && o.castShadow) || o.map) return false;
      watch(o, lightInputs);
      watch(o.color, rgb);
      watch(o.groundColor, rgb);
      if (o.target) targets.push(o.target);
    } else if (o.isMesh) {
      if (
        o.isSkinnedMesh ||
        o.isBatchedMesh ||
        o.morphTargetInfluences ||
        o[quads] ||
        !material(o.material) ||
        !geometry(o.geometry) ||
        !attribute(o.instanceMatrix) ||
        !attribute(o.instanceColor)
      )
        return false;
      const {
        material: m,
        geometry: g,
        frustumCulled,
        castShadow,
        receiveShadow,
        count,
        instanceMatrix,
        instanceColor,
        morphTexture,
        morphTargetInfluences,
        [instanceSource]: source,
      } = o;
      if (events) {
        watch(o, meshInputs);
        // The stream binding is a deletable symbol, not an observed field.
        checks.push(() => o[instanceSource] === source);
      } else
        checks.push(
          () =>
            o.material === m &&
            o.geometry === g &&
            o.frustumCulled === frustumCulled &&
            o.castShadow === castShadow &&
            o.receiveShadow === receiveShadow &&
            o.count === count &&
            o.instanceMatrix === instanceMatrix &&
            o.instanceColor === instanceColor &&
            o.morphTexture === morphTexture &&
            o.morphTargetInfluences === morphTargetInfluences &&
            o[instanceSource] === source,
        );
      if (o.frustumCulled && !o.isInstancedMesh) {
        const sphere =
          o.boundingSphere === undefined ? o.geometry.boundingSphere : o.boundingSphere;
        watch(o, ['boundingSphere']);
        watch(o.geometry, ['boundingSphere']);
        watch(sphere, ['center', 'radius']);
        watch(sphere?.center, xyz);
      }
    } else if (o.isLine || o.isPoints || o.isSprite || o.isCamera || o.isLOD) return false;
    return o.children.every(visit);
  }
  if (!visit(scene)) return null;
  for (const target of targets) {
    if (nodes.has(target)) continue;
    if (target.parent || target.children.length || !transform(target)) return null;
    watch(target, ['parent', 'children']);
    array(target.children);
  }
  watch(scene, ['environment', 'background', 'fog']);
  watch(scene.background, rgb);
  watch(scene.fog, ['color', 'near', 'far', 'density']);
  watch(scene.fog?.color, rgb);
  const token = { dirty: false };
  const releases = [];
  function release() {
    for (const undo of releases) undo();
    releases.length = 0;
  }
  if (events) {
    try {
      for (const [o, keys] of events) {
        const rest = observe(o, keys, token, releases);
        if (rest.length) poll(o, rest);
      }
    } catch (error) {
      release();
      throw error;
    }
    events.clear();
  }
  function sameArrays(arrays) {
    for (let i = 0; i < arrays.length; i += 2) {
      const a = arrays[i],
        values = arrays[i + 1];
      if (a.length !== values.length) return false;
      for (let k = 0; k < a.length; k++) if (a[k] !== values[k]) return false;
    }
    return true;
  }
  return {
    nodes: nodes.size,
    tracking: events ? 'events' : 'scan',
    release,
    ordered() {
      if (sameArrays(order)) return true;
      // Direct array reordering bypasses parent setters. Rebuild native
      // traversal slots even if another change also invalidates this view.
      transforms?.invalidateOrder();
      return false;
    },
    valid() {
      if (token.dirty) return false;
      if (transforms && !transforms.valid()) return false;
      for (let i = 0; i < checks.length; i++) if (!checks[i]()) return false;
      for (let i = 0; i < fields.length; i += 3) {
        const o = fields[i],
          keys = fields[i + 1],
          values = fields[i + 2];
        for (let k = 0; k < keys.length; k++) if (o[keys[k]] !== values[k]) return false;
      }
      return sameArrays(arrays);
    },
  };
}

export class SceneSync {
  #visibility = new Visibility();
  #instances = new InstanceRuns();
  #materialKeys = [];
  #warnedClearcoat = new WeakSet();
  #warnedTransmission = new WeakSet();
  #warnedNormalFilter = new WeakSet();
  #materialPass = 0;
  #materialEdits = none;
  #committed;
  #snapshot;
  invalidateSnapshot() {
    this.#snapshot?.guard?.release();
    this.#snapshot = undefined;
  }
  // A fixed scene may still have live simulation batches. Keep the selected
  // draw list, camera packet and material table, never a copy of the poses.
  #replay(plan, info, clock) {
    const { backend, streams, width, height, view, palette, slots } = plan;
    const counters = { ...plan.idle };
    const start = clock();
    let bytes = 0;
    for (const batch of streams) bytes += sync(backend, batch, batch.slot, counters);
    const synced = clock();
    this.#committed = null;
    let accepted;
    if (plan.ticket !== undefined) {
      accepted = backend.render_retained(plan.ticket);
      if (accepted) {
        counters.transferBytes -= view.byteLength;
      } else {
        // A different renderer submitted in between. Restore both halves.
        accepted = backend.render(width, height, view, palette);
        if (accepted) {
          plan.ticket = plan.committed.ticket = backend.retained_view();
          counters.transferCalls++;
          counters.materialEdits = slots;
          counters.materialBytes = palette.byteLength;
          counters.transferBytes += palette.byteLength;
        }
      }
    } else
      accepted = backend.render_materials
        ? backend.render_materials(view, slots, none)
        : backend.render(width, height, view, palette);
    if (!accepted) return;
    const submitted = clock();
    if (backend.render_materials) this.#committed = plan.committed;
    this.#snapshot = plan;
    info.render.frame++;
    info.render.calls = backend.draws();
    info.render.triangles = plan.triangles;
    counters.instanceBytes = bytes;
    counters.path = backend.path();
    counters.instances = backend.instances();
    counters.visibilityDispatches = backend.dispatches();
    counters.syncMs = start == null ? null : synced - start;
    counters.submitMs = start == null ? null : submitted - synced;
    info.tide = counters;
  }
  #tree = new TransformSync();
  #batches = new Map();
  #watchers = new WeakMap();
  #drawing = false;
  #retire = new Set();
  #closed = false;

  // A shared geometry, material or texture has one listener per renderer.
  // Bindings belong to a batch generation, not its reusable draw key.
  #watch(batch, resource, pass) {
    if (!batch.backend.remove || !resource?.addEventListener) return;
    // EventDispatcher lazily installs a listener table. Sealed imported
    // objects without one are still evicted when absent from the next pass.
    if (!resource._listeners && !Object.isExtensible(resource)) return;
    if (!batch.owners.has(resource)) {
      let record = this.#watchers.get(resource);
      if (!record) {
        const batches = new Set();
        const release = () => {
          if (this.#watchers.get(resource) !== record) return;
          for (const member of batches) this.#retire.add(member);
          if (!this.#drawing) this.#flush();
        };
        record = { batches, release };
        this.#watchers.set(resource, record);
        resource.addEventListener('dispose', release);
      }
      record.batches.add(batch);
    }
    batch.owners.set(resource, pass);
  }

  #unwatch(batch, keepPass) {
    for (const [resource, pass] of batch.owners) {
      if (pass === keepPass) continue;
      batch.owners.delete(resource);
      const record = this.#watchers.get(resource);
      record.batches.delete(batch);
      if (!record.batches.size) {
        this.#watchers.delete(resource);
        resource.removeEventListener('dispose', record.release);
      }
    }
  }

  // Environment and projector bind groups live outside the mesh batches.
  #lights = new Map();
  #trackLight(kind, texture, backend) {
    const old = this.#lights.get(kind);
    if (old?.texture === texture) return;
    if (old) this.#unwatch(old);
    const binding = { kind, texture, backend, owners: new Map() };
    this.#lights.set(kind, binding);
    this.#watch(binding, texture, this.#materialPass);
  }

  #remove(batch, counters) {
    if (batch.kind) {
      if (this.#lights.get(batch.kind) !== batch) return;
      this.#lights.delete(batch.kind);
      this.#unwatch(batch);
      if (batch.kind === 'environment') {
        this.#environment = null;
        batch.backend.environment_image(0, 0, noPixels, false, false);
      } else {
        this.#projector = null;
        batch.backend.projector_image(0, 0, noPixels, false);
      }
      counters.transferCalls++;
      return;
    }
    if (this.#batches.get(batch.key) !== batch) return;
    this.#batches.delete(batch.key);
    this.#unwatch(batch);
    if (batch.image) batch.image.refs--;
    if (batch.surface) this.#surfaces.release(batch.backend, batch.surfaceRecords, counters);
    counters.transferCalls++;
    batch.backend.remove(batch.id);
  }

  #flush() {
    if (!this.#retire.size) return;
    this.invalidateSnapshot();
    const pending = [...this.#retire];
    this.#retire.clear();
    const counters = { transferCalls: 0 };
    for (const batch of pending) this.#remove(batch, counters);
  }

  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.invalidateSnapshot();
    this.#committed = null;
    for (const batch of this.#batches.values()) this.#retire.add(batch);
    for (const light of this.#lights.values()) this.#retire.add(light);
    this.#flush();
  }
  #id = 0;
  #images = new Images();
  #surfaces = new SurfaceImages();
  #environment;
  #projector;
  #syncProjector(backend, lights, light) {
    // Rust packs point lights first, then spots in stable order.
    lights.splice(lights.indexOf(light), 1);
    lights.unshift(light);
    const map = light.map;
    if (!map) return;
    if (
      !backend.projector_image ||
      map.type !== UnsignedByteType ||
      map.format !== RGBAFormat ||
      map.mapping !== UVMapping ||
      map.isRenderTargetTexture ||
      map.isCubeTexture ||
      map.isCompressedTexture ||
      ![SRGBColorSpace, LinearSRGBColorSpace, NoColorSpace].includes(map.colorSpace)
    )
      fail('SpotLight.map requires an RGBA8 2D texture and projector backend');
    if (!map.image?.width || !map.image?.height) return;
    const last = this.#projector;
    this.#trackLight('projector', map, backend);
    if (
      last?.source === map.source &&
      last.version === map.source.version &&
      last.image === map.image &&
      last.space === map.colorSpace
    )
      return;
    backend.projector_image(...pixels(map), map.colorSpace === SRGBColorSpace);
    this.#projector = {
      source: map.source,
      version: map.source.version,
      image: map.image,
      space: map.colorSpace,
    };
  }
  #frustum = new Frustum();
  #clip = new Matrix4();

  // A renderer has one active probe, shared by all batches and cameras.
  // Source edits rebake the cubes. Camera, intensity and yaw edits never do.
  #syncEnvironment(backend, scene, counters, objects) {
    let sourceMap = scene.environment;
    let intensity = scene.environmentIntensity ?? 1;
    let explicit = false,
      implicit = false,
      transmitting = false;
    // One lighting probe per view. Reject competing environments instead
    // of letting the last material alter every other object's reflections.
    if (backend.physical_maps)
      for (const object of objects) {
        const m = scene.overrideMaterial ?? object.material;
        if (!m?.isMeshStandardMaterial) continue;
        if (m.transmission > 0) transmitting = true;
        const input = m.envMap;
        if (!input) {
          implicit = true;
          continue;
        }
        if (!sharedProbe(m, scene, backend)) continue;
        const strength = m.envMapIntensity ?? 1;
        if ((sourceMap && input !== sourceMap) || (explicit && strength !== intensity))
          fail('only one shared environment and intensity per view');
        sourceMap = input;
        intensity = strength;
        explicit = true;
      }
    if (
      explicit &&
      implicit &&
      (!scene.environment || intensity !== (scene.environmentIntensity ?? 1))
    )
      fail('cannot mix different environment intensities or probes in a view');
    const map = panorama(sourceMap);
    const hdr = map?.type === HalfFloatType;
    if (
      hdr &&
      (!map.isDataTexture || map.colorSpace === SRGBColorSpace || !backend.environment_hdr)
    )
      fail('expected a linear RGBA16F DataTexture and HDR environment support');
    const srgb = map?.colorSpace === SRGBColorSpace;
    if (map && (!backend.environment_image || !backend.environment_light))
      fail('scene.environment requires the live renderer');
    if (
      map &&
      (!map.isTexture ||
        map.mapping !== EquirectangularReflectionMapping ||
        (!hdr && map.type !== UnsignedByteType) ||
        map.format !== RGBAFormat ||
        map.isCubeTexture ||
        map.isCompressedTexture ||
        map.isVideoTexture ||
        map.isDataArrayTexture ||
        map.isData3DTexture ||
        map.isRenderTargetTexture ||
        (!srgb && map.colorSpace !== NoColorSpace && map.colorSpace !== LinearSRGBColorSpace))
    )
      fail('scene.environment needs an equirectangular RGBA8 or RGBA16F reflection texture');
    const image = map?.image;
    if (!image?.width || !image.height || (map.isDataTexture && !image.data)) {
      if (map) counters.environmentMap = 'pending';
      if (this.#environment) this.#remove(this.#lights.get('environment'), counters);
      return;
    }
    const rotation = scene.environmentRotation;
    const yaw = rotation?.y ?? 0;
    if (!Number.isFinite(intensity) || intensity < 0 || !Number.isFinite(Math.fround(intensity)))
      fail('scene.environmentIntensity must be finite and nonnegative');
    if (
      (rotation && (rotation.x !== 0 || rotation.z !== 0)) ||
      !Number.isFinite(yaw) ||
      !Number.isFinite(Math.fround(yaw))
    )
      fail('scene.environmentRotation supports a finite Y rotation only');
    const { source, flipY } = map;
    let current = this.#environment;
    if (
      !current ||
      current.source !== source ||
      current.version !== source.version ||
      current.image !== image ||
      current.hdr !== hdr ||
      (hdr && transmitting && !current.transmitting) ||
      current.srgb !== srgb ||
      current.flipY !== flipY
    ) {
      let bytes;
      if (hdr) {
        const { width, height, data } = image;
        if (
          !(data instanceof Uint16Array) ||
          !Number.isSafeInteger(width) ||
          !Number.isSafeInteger(height) ||
          width < 1 ||
          height < 1 ||
          data.length !== width * height * 4
        )
          fail('expected RGBA16F environment pixels');
        bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        backend.environment_hdr(width, height, bytes, flipY, transmitting);
      } else {
        const pixels8 = pixels(map);
        bytes = pixels8[2];
        backend.environment_image(pixels8[0], pixels8[1], bytes, srgb, flipY);
      }
      current = this.#environment = {
        source,
        version: source.version,
        image,
        srgb,
        flipY,
        hdr,
        transmitting,
      };
      counters.transferCalls++;
      counters.textureUploads++;
      counters.textureBytes += bytes.byteLength;
      counters.environmentBakes++;
    } else counters.textureReuses++;
    this.#trackLight('environment', sourceMap, backend);
    if (current.intensity !== intensity || current.yaw !== yaw) {
      backend.environment_light(intensity, yaw);
      current.intensity = intensity;
      current.yaw = yaw;
      counters.transferCalls++;
    }
    counters.environmentMap = hdr ? 'equirectangular-hdr' : 'equirectangular';
    counters.environmentIntensity = intensity;
  }

  draw(...args) {
    // Keep old subscriptions alive during re-extraction so common resources
    // only exchange tokens. Release even if submission fails or throws.
    if (this.#closed || this.#drawing) throw Error('Inactive or reentrant scene submission');
    const previous = this.#snapshot?.guard;
    this.#drawing = true;
    try {
      return this.#draw(...args);
    } finally {
      this.#drawing = false;
      if (previous && previous !== this.#snapshot?.guard) previous.release();
      this.#flush();
    }
  }

  #draw(
    backend,
    scene,
    camera,
    width,
    height,
    background,
    info,
    shadowMap,
    diagnostics = false,
    exposure = null,
    target = 0,
    unsupportedPrimitives = 'error',
    overlay = null,
    layer = null,
    revision = undefined,
  ) {
    const custom = [];
    const diagnostic = diagnostics ? { skipped: 0, simplified: 0 } : null;
    const shadows = shadowMap?.enabled === true;
    if (!scene?.isObject3D || !camera?.isCamera) fail('render expects an Object3D and Camera');
    const clock = globalThis.__native?.clock ?? (() => globalThis.performance?.now());
    const start = clock();
    const last = this.#snapshot;
    this.#snapshot = undefined;
    const eligible =
      revision !== undefined &&
      !target &&
      !diagnostic &&
      !overlay?.children.length &&
      camera.parent === null &&
      !scene.overrideMaterial;
    if (eligible && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    const fast =
      eligible &&
      !!backend.createTransformTree &&
      globalThis.__tideRetainedV30 !== true &&
      globalThis.__tideRetainedScan !== true;
    // Compare camera matrices in place. The scalar key is shared by both
    // paths so adding another dependency cannot invalidate matrix offsets.
    const key = eligible
      ? [
          backend,
          scene,
          camera,
          revision,
          revision === null && globalThis.__tideRetainedScan === true,
          width,
          height,
          background,
          exposure,
          shadows,
          shadowMap?.type,
          unsupportedPrimitives,
          !!layer,
          camera.layers.mask,
          camera.coordinateSystem,
        ]
      : null;
    if (key && !fast)
      key.push(
        ...camera.matrixWorld.elements,
        ...camera.projectionMatrix.elements,
        ...camera.matrixWorldInverse.elements,
      );
    if (
      (!last?.guard || last.guard.ordered()) &&
      key &&
      last &&
      fast === last.fast &&
      unchanged(last.key, key) &&
      (!fast ||
        (sameMatrix(last.world, 0, camera.matrixWorld.elements) &&
          sameMatrix(last.projection, 0, camera.projectionMatrix.elements) &&
          sameMatrix(last.inverse, 0, camera.matrixWorldInverse.elements))) &&
      (!last.guard || last.guard.valid()) &&
      // Both the binding symbol and count are part of the automatic guard.
      ((fast && last.guard) ||
        last.bindings.every(
          ([mesh, source, n]) => mesh[instanceSource] === source && mesh.count === n,
        ))
    ) {
      return this.#replay(last, info, clock);
    }
    const matrix = this.#tree.update(backend, scene);
    if (!eligible && camera.parent === null && camera.matrixWorldAutoUpdate)
      camera.updateMatrixWorld();

    const matrixMs = start == null ? null : clock() - start;
    const pass = ++this.#materialPass;
    const previous =
      !target &&
      backend.render_materials &&
      this.#committed?.backend === backend &&
      (this.#committed.ticket === undefined || this.#committed.ticket === backend.retained_view())
        ? this.#committed.styles
        : null;
    const slots = new Map(),
      styles = [],
      palette = [],
      lights = [],
      objects = [];
    const counters = {
      ...matrix,
      matrixMs,
      cameraTarget: target,
      skippedShaderPrimitives: 0,
      materialVariants: 0,
      materialReused: 0,
      materialEdits: 0,
      materialBytes: 0,
      nodesVisited: 0,
      extractionPasses: 0,
      extractionReuses: 0,
      extractionCandidates: 0,
      extractionEdits: 0,
      extractionBytes: 0,
      transferCalls: matrix.matrixCalls,
      transferBytes: matrix.matrixBytes,
      boundBatches: 0,
      boundInstances: 0,
      regionBatches: 0,
      regionInstances: 0,
      geometryBytes: 0,
      packedBatches: 0,
      packedVertices: 0,
      gpuSkins: 0,
      nativeBones: 0,
      nativePoseBytes: 0,
      poseUpdates: 0,
      poseBytes: 0,
      indexUpdates: 0,
      indexBytes: 0,
      culled: 0,
      renderWorldTests: 0,
      renderWorldEdits: 0,
      renderWorldTransforms: 0,
      renderWorldFallbacks: 0,
      imageUploadBytes: 0,
      worldBatches: 0,
      worldInstances: 0,
      worldSkipped: 0,
      worldBytes: 0,
      nativePoints: 0,
      nativeQuadBytes: 0,
      nativePointBytes: 0,
      passDraws: 0,
      passEdits: 0,
      passBytes: 0,
      passExpandedBytes: 0,
      nativeCullTests: 0,
      nativeCulled: 0,
      nativeCullBytes: 0,
      verticesSaved: 0,
      surfaceBatches: 0,
      surfaceEdits: 0,
      pendingSurfaceMaps: 0,
      textureUploads: 0,
      textureBytes: 0,
      canvasUploadBytes: 0,
      textureReuses: 0,
      gpuShaderBatches: 0,
      gpuShaderUpdates: 0,
      bakedShaders: 0,
      shaderUpdates: 0,
      customHooks: 0,
      expandedPoints: 0,
      expandedSegments: 0,
      physicalApproximations: 0,
      environmentApproximations: 0,
      environmentMap: 'none',
      environmentIntensity: 0,
      environmentBakes: 0,
      independentEmissiveMaps: 0,
      fragmentAO: 0,
      vertexAO: 0,
    };
    for (const b of this.#batches.values()) b.objects.length = 0;
    this.#tree.visit(scene, counters, (object) => {
      if (!object.layers.test(camera.layers)) return;
      if (object.isLight) lights.push(object);
      else if (object.isMesh || object.isLine || object.isPoints || object.isSprite)
        objects.push(object);
    });
    const { sun, projector, caster } = selectLights(lights, shadows);
    if (projector?.isSpotLight) this.#syncProjector(backend, lights, projector);
    if (this.#projector && !projector?.map?.image?.width)
      this.#remove(this.#lights.get('projector'), counters);
    const view = viewData(scene, camera, background, lights, sun, caster, fast);
    this.#syncEnvironment(backend, scene, counters, objects);
    // Linear render targets must not receive the canvas sRGB conversion.
    if (target) view.push(-4, 0);
    else if (exposure !== null) {
      if (exposure < 0) view.push(-3, -1 - exposure);
      else view.push(-2, exposure);
    }
    const frustum = this.#frustum;
    frustum.setFromProjectionMatrix(
      this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem,
    );
    const shadowVolume = caster?.shadow.getFrustum();
    const tree = matrix.matrixNativeScan ? this.#tree.nativeTree(scene) : null;
    const visible = this.#visibility.test(backend, objects, frustum, shadowVolume, counters, tree);
    // Separate overlay extraction, shared surface submission. Never insert
    // screen meshes in the world's visibility index or its instance packets.
    const sky = skyMesh(scene, camera, exposure);
    if (sky) objects.push(sky);
    const worldCount = objects.length;
    if (overlay?.children.length) {
      overlay.updateMatrixWorld();
      overlay.traverseVisible((mesh) => {
        if (mesh.isMesh && mesh.layers.test(camera.layers)) objects.push(mesh);
      });
    }
    counters.overlayMeshes = objects.length - worldCount;
    objects.forEach((object, index) => {
      const original = object;
      const screen = index >= worldCount;
      const state = screen || sky === object ? 1 : visible?.[index];
      const override = screen || sky === object ? null : scene.overrideMaterial;
      if (state === 2) {
        counters.nativeCulled++;
        counters.culled++;
        return;
      }
      if (!diagnostic && (object.isPoints || object.isLineSegments)) {
        if (unsupportedPrimitives === 'skip' && object.material?.isShaderMaterial) {
          counters.skippedShaderPrimitives++;
          return;
        }
        object = expandPrimitive(
          object,
          camera,
          width,
          height,
          counters,
          override ? null : backend,
        );
        if (!object) return;
      }
      if (!object.isMesh) {
        if (diagnostic) {
          diagnostic.skipped++;
          return;
        }
        fail('unsupported drawable ' + object.type);
      }
      if (object.isBatchedMesh || (object.isInstancedMesh && object.morphTexture))
        fail('batched meshes and instanced morph targets are unsupported');
      let m = override ?? object.material;
      let g = object.geometry,
        baked;
      if (
        object[instanceSource] &&
        (object[instanceSource].count !== object.count || m?.isShaderMaterial)
      )
        fail('Bound instances require a standard material and ownership of the instance count');
      if (object.isInstancedMesh && object.count === 0) return;
      if (!g.attributes.position && !object[quads]) return;
      // Coarse CPU rejection precedes costly material work and uploads.
      // Preserve off-camera shadow casters and deformed meshes. Instanced
      // draws are handled by the GPU visibility path.
      if (
        !state &&
        object.frustumCulled &&
        !object.isInstancedMesh &&
        !hasPose(object) &&
        !intersects(frustum, object, fast) &&
        !(object.castShadow && shadowVolume?.intersectsObject(object))
      ) {
        counters.culled++;
        return;
      }
      if (diagnostic) {
        if (
          !m.visible ||
          !m.color ||
          m.isShaderMaterial ||
          m.transparent ||
          m.alphaTest ||
          m.side === 1 ||
          m.depthTest === false ||
          m.depthWrite === false
        ) {
          diagnostic.skipped++;
          return;
        }
        // Position, instance transforms, normals and vertex tints still come
        // from the app. Ignore all maps and shader hooks in this pass.
        diagnostic.simplified++;
        m = {
          diagnostic: true,
          visible: true,
          color: m.color,
          opacity: 1,
          emissive: m.emissive,
          emissiveIntensity: m.emissiveIntensity,
          vertexColors: m.vertexColors && object.geometry.attributes.color?.itemSize === 3,
          isMeshBasicMaterial: m.isMeshBasicMaterial,
          isMeshLambertMaterial: !m.isMeshBasicMaterial,
        };
      }
      if (Array.isArray(m)) fail('material groups are not supported');

      if (!m.visible) return;
      if (m.transmission > 0 && !scene.environment && !sharedProbe(m, scene, backend))
        fail(describeMaterial(object, m, target) + 'transmission requires an environment probe');
      if (layer && !diagnostic) {
        if (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
          fail(
            describeMaterial(object, m, target) +
              'onBeforeCompile is unsupported. Use ShaderMaterial with explicit GLSL.',
          );
        if (m.isShaderMaterial) {
          custom.push({ o: object, m });
          return;
        }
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
      if (m.isShaderMaterial) {
        baked = bakeShader(object, m, camera, pixels, backend);
        if (baked.reason) fail('unsupported material ' + m.type + ': ' + baked.reason);
        g = baked.geometry;
        m = baked.material;
        if (!baked.shade) counters.bakedShaders++;
        if (baked.updated) counters.shaderUpdates++;
      }
      if (m.onBeforeCompile && m.onBeforeCompile !== Material.prototype.onBeforeCompile)
        counters.customHooks++;
      // Lambert uses the same per-fragment emission term as Standard.
      // Other surface maps still require the metallic-roughness pipeline.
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
      const pbr = !!(
        extendedSurface(m) ||
        sampledAO ||
        m.roughnessMap ||
        m.metalnessMap ||
        m.normalMap ||
        (m.isMeshPhysicalMaterial && m.clearcoat > 0 && backend.pbr_maps && backend.pbr_image)
      );
      const surface =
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
      for (const key of ['roughnessMap', 'metalnessMap', 'normalMap'])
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
        (m.normalMap?.anisotropy > 1 || (m.clearcoat > 0 && m.clearcoatNormalMap?.anisotropy > 1));
      if (m.isMeshPhysicalMaterial && (m.clearcoat > 0 || m.transmission > 0 || anisotropicNormal))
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
          code: 'TRANSMISSION_ENVIRONMENT',
          materialId: m.id,
          objectId: object.id,
          message:
            describeMaterial(object, m, target) +
            'transmission samples the distant environment. Local meshes, recursive refraction and transmissionResolutionScale are not sampled.',
        });
      }
      if (m.envMap && scene.environment && !sharedProbe(m, scene, backend))
        fail('per-material envMap overrides of scene.environment are unsupported');
      if (m.envMap && m.envMapIntensity !== 0 && !sharedProbe(m, scene, backend))
        counters.environmentApproximations++;
      const range = g.drawRange,
        start = range.start;
      const available = object[quads]
        ? object[quads].count * 6
        : (g.index?.count ?? g.attributes.position.count) - start;
      const count = Math.min(range.count, available);
      if (count <= 0) return;
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        !Number.isSafeInteger(count) ||
        count % 3 !== 0
      )
        fail('invalid triangle draw range');
      // Distinct materials with the same shader factors can share a draw.
      // Keep per-object tints in the instance stream, including on color edits.
      const shadowFlags = shadows
        ? (object.castShadow ? 4 : 0) | (object.receiveShadow ? 8 : 0)
        : 0;

      const rgb = m.vertexColors && g.attributes.color;
      const colored = !!rgb || !!ao;
      const hdr = rgb && !diagnostic && rgb.array instanceof Float32Array;
      const perBatch = object.isInstancedMesh || Math.max(m.color.r, m.color.g, m.color.b) > 1;
      // A shared material can occur in several shader variants within one
      // pass. Group by all per-mesh flags without retaining stale uniforms.
      const variant = (shadowFlags >> 2) | (colored ? 4 : 0) | (hdr ? 8 : 0) | (perBatch ? 16 : 0);
      const keys = (this.#materialKeys[variant] ??= new WeakMap());
      const materialKey = baked ? object : m;
      let entry = keys.get(materialKey);
      if (entry?.pass !== pass) {
        counters.materialVariants++;
        const flags = shadowFlags | (colored ? 16 : 0);
        const next = materialRow(
          m,
          perBatch,
          hdr,
          baked?.farDepth || object === sky,
          flags,
          exposure,
          entry,
        );
        if (entry === next) counters.materialReused++;
        else keys.set(materialKey, next);
        entry = next;
        entry.pass = pass;
        let slot = slots.get(entry.style);
        if (slot === undefined) {
          slot = slots.size;
          if (slot >= 255) fail('at most 255 visible material variants per frame');
          slots.set(entry.style, slot);
          if (backend.render_materials) styles.push(entry.style);
          // A retained view may have to repair a stale host ticket after
          // sparse edits. Keep its complete palette locally for that case.
          if (!previous || (fast && backend.render_retained)) palette.push(...entry.row);
          if (!previous) {
            counters.materialEdits++;
          } else if (previous[slot] !== entry.style) {
            const offset = 9 * counters.materialEdits++;
            if (offset + 9 > this.#materialEdits.length) {
              const dst = new Float32Array(Math.max(72, offset * 2));
              dst.set(this.#materialEdits);
              this.#materialEdits = dst;
            }
            this.#materialEdits[offset] = slot;
            this.#materialEdits.set(entry.row, offset + 1);
          }
        }
        entry.slot = slot;
      }
      // Distinct material state can share geometry across changing frame
      // parameters. Do not invalidate the vertex buffers for a light fade.
      const batchKey =
        object.isInstancedMesh || hasPose(object) || baked
          ? 'o' + object.id
          : surface || m.transparent || m.emissiveMap || perBatch
            ? 'm' + m.id + ':' + shadowFlags
            : entry.style;
      const key =
        (screen ? 'ui:' : '') +
        (surface ? 'surface:' + m.id + ':' : '') +
        g.id +
        ':' +
        (m.map?.id ?? '-') +
        ':' +
        (ao?.id ?? '-') +
        ':' +
        batchKey;
      let b = this.#batches.get(key);
      if (!b) {
        b = { id: ++this.#id, objects: [], key, owners: new Map(), backend };
        this.#batches.set(key, b);
      }
      if (!b.objects.length || b.material !== m) {
        this.#watch(b, override ?? original.material, pass);
      }
      if (!b.objects.length) {
        // The source can differ from a CPU-expanded primitive or shader bake.
        this.#watch(b, original.geometry, pass);
        if (original.isInstancedMesh) this.#watch(b, original, pass);
        this.#watch(b, m.map, pass);
        this.#watch(b, m.aoMap, pass);
        if (surface) {
          this.#watch(b, m.roughnessMap, pass);
          this.#watch(b, m.metalnessMap, pass);
          this.#watch(b, m.normalMap, pass);
          this.#watch(b, m.emissiveMap, pass);
          this.#watch(b, m.clearcoatNormalMap, pass);
          this.#watch(b, m.transmissionMap, pass);
          this.#watch(b, m.thicknessMap, pass);
          this.#watch(b, m.alphaMap, pass);
        }
        b.start = start;
        b.count = count;
        b.material = m;
        b.surface = surface;
        b.screen = screen;
        b.override = baked?.material ?? override;
        b.shade = baked?.shade;
        if (b.shade) b.shade.camera = camera;
        b.white = perBatch;
        b.hdr = hdr;
        b.source = g;
        b.slot = entry.slot;
      }
      b.objects.push(object);
    });
    const walked = clock();
    // Batch ordinary mesh updates once per render. Never submit a stale
    // Rust world for a manually controlled subtree.
    const runs = tree?.syncInstances && matrix.matrixFallbacks === 0 ? this.#instances : null;
    runs?.begin();
    let bytes = 0,
      triangles = 0,
      uploads = 0;
    for (const b of this.#batches.values()) {
      if (!b.objects.length) {
        // A mirror and the main camera often see disjoint terrain. Hide a
        // batch for the other view without rebuilding its mesh on return.
        // Release on a miss in its own view, or after four intervening
        // passes if that view stops rendering. Never retain failed uploads.
        if (b.lastTarget !== target && pass - b.lastPass <= 4) {
          if (!b.hidden) {
            b.state = null;
            counters.transferCalls++;
            backend.sync(b.id, 0, none, none, none);
            b.hidden = true;
          }
          continue;
        }
        this.#remove(b, counters);
        continue;
      }
      this.#unwatch(b, pass);
      const mesh = b.objects[0];
      const replaced = geometry(
        backend,
        b,
        mesh,
        b.material,
        b.start,
        b.count,
        this.#images,
        counters,
      );
      if (replaced) uploads++;
      if (b.surface) this.#surfaces.sync(backend, b, replaced, counters);
      b.lastTarget = target;
      b.lastPass = pass;
      b.hidden = false;
      if (b.screen || !runs?.queue(b, counters)) bytes += sync(backend, b, b.slot, counters);
      triangles += b.triangles * (mesh.isInstancedMesh ? mesh.count : b.objects.length);
    }
    if (runs) bytes += runs.flush(tree, backend, counters, sync);
    // Data submission methods only. Count array payloads separately from
    // scalar arguments, read-only statistics and actual GPU instance writes.
    counters.transferCalls += uploads + 1;
    counters.materialBytes = counters.materialEdits * (previous ? 36 : 32);
    counters.transferBytes +=
      counters.geometryBytes -
      counters.nativeQuadBytes +
      counters.textureBytes -
      counters.canvasUploadBytes -
      counters.imageUploadBytes +
      4 * view.length +
      counters.materialBytes;
    // Publish only after the host accepted the submission. A rejected frame
    // or a warmup backend forces a complete replacement on the next draw.
    this.#committed = null;
    const synced = clock();
    const shaders = custom.length ? layer(custom) : null;
    if (shaders) {
      triangles += shaders.render.triangles;
      for (const key of [
        'passDraws',
        'passBytes',
        'passEdits',
        'passExpandedBytes',
        'transferCalls',
        'geometryBytes',
        'textureBytes',
        'transferBytes',
        'textureUploads',
      ]) {
        counters[key] = (counters[key] ?? 0) + (shaders.tide[key] ?? 0);
      }
    }
    const accepted = target
      ? backend.target_scene(target, Float32Array.from(view), Float32Array.from(palette))
      : previous
        ? backend.render_materials(
            Float32Array.from(view),
            slots.size,
            counters.materialEdits
              ? this.#materialEdits.subarray(0, 9 * counters.materialEdits)
              : none,
          )
        : backend.render(width, height, view, palette);
    if (!accepted) return;
    if (!target && backend.render_materials) this.#committed = { backend, styles };
    const submitted = clock();
    info.render.frame++;
    info.render.calls = backend.draws();
    info.render.triangles = triangles;
    info.tide = {
      ...counters,
      batchMs: start == null ? null : walked - start - matrixMs,
      syncMs: start == null ? null : synced - walked,
      submitMs: start == null ? null : submitted - synced,
      materialSlots: slots.size,
      path: backend.path(),
      instances: backend.instances(),
      visibilityDispatches: backend.dispatches(),
      instanceBytes: bytes + (shaders?.tide.instanceBytes ?? 0),
      geometryUploads: uploads + (shaders?.tide.geometryUploads ?? 0),
      adapter: backend.adapter(),
      ...(diagnostic ? { diagnostics: diagnostic } : {}),
      retainedScene: false,
      retainedChecks: 0,
    };
    // Exclude live deformation, unready assets and custom passes. A zero
    // count stream has no batch, so rebuilding on a count change is vital.
    if (
      key &&
      !shaders &&
      !counters.pendingSurfaceMaps &&
      counters.environmentMap !== 'pending' &&
      !counters.customHooks &&
      !counters.bakedShaders &&
      objects.every(
        (o) =>
          o.isMesh && !o.isSkinnedMesh && !o.morphTargetInfluences && !o.material?.isShaderMaterial,
      )
    ) {
      const bindings = objects
        .filter((o) => o[instanceSource])
        .map((o) => [o, o[instanceSource], o.count]);
      const streams = [...this.#batches.values()].filter((b) => b.objects[0]?.[instanceSource]);
      if (
        bindings.length &&
        streams.length &&
        bindings.every(([o, , n]) => n === 0 || streams.some((b) => b.objects[0] === o))
      ) {
        const guard =
          revision === null
            ? sceneGuard(
                scene,
                matrix.matrixNativeScan ? this.#tree.retainedTransforms(scene) : null,
                shadows,
              )
            : null;
        if (revision === null && !guard) return;
        const idle = { ...info.tide };
        for (const name in idle) if (typeof idle[name] === 'number') idle[name] = 0;
        for (const field of [
          'materialSlots',
          'environmentIntensity',
          'physicalApproximations',
          'environmentApproximations',
          'independentEmissiveMaps',
          'vertexAO',
          'fragmentAO',
        ]) {
          idle[field] = info.tide[field];
        }
        idle.retainedScene = true;
        idle.retainedChecks = guard?.nodes ?? 0;
        idle.retainedTracking = guard?.tracking ?? 'manual';
        idle.transferCalls = 1;
        idle.transferBytes = 4 * (view.length + (backend.render_materials ? 0 : palette.length));
        const ticket =
          fast && this.#committed && backend.render_retained && backend.retained_view
            ? backend.retained_view()
            : undefined;
        if (ticket !== undefined) this.#committed.ticket = ticket;
        this.#snapshot = {
          fast,
          ticket,
          world: fast && camera.matrixWorld.elements.slice(),
          projection: fast && camera.projectionMatrix.elements.slice(),
          inverse: fast && camera.matrixWorldInverse.elements.slice(),
          key,
          guard,
          backend,
          bindings,
          streams,
          triangles,
          width,
          height,
          view: Float32Array.from(view),
          palette: Float32Array.from(palette),
          slots: slots.size,
          committed: this.#committed,
          idle,
        };
      }
    }
  }
}
