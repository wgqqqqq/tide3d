// Pack changed vertex data and update instance streams independently.
import { BufferAttribute, DynamicDrawUsage, Vector2 } from './three.core.js';
import { instanceSource, submitInstances, groupedSource } from './instances.js';
import { isFreshWebPose, webPoseRevision } from './pose-matrices.js';
import { quads } from './primitives.js';
import { sameMatrix } from './scene-guard.js';
import { sceneMipFlags } from './texture-sampling.js';
import { visitFactors } from './physical-factors.js';
import { pixels, readAO } from './scene-images.js';
import { activeAO, describeMaterial, fragmentAO, white } from './scene-materials.js';
import { fail, none, unchanged } from './scene-resources.js';
import { bakeShader, syncShade } from './shaders.js';
import { appendPose, hasPose, posedGeometry, restPose, skinStream, syncPose } from './skin.js';

const version = (a) => a?.data?.version ?? a?.version;

function channel(v, max) {
  if (!Number.isFinite(v)) fail('vertex colors must be finite');
  return Math.round(Math.max(0, Math.min(1, v)) * max);
}

// Static anisotropic meshes can reuse the packed normal/tint lane. Store
// tangent direction with octahedral UNORM11x2 and preserve handedness.
function packTangent(data, offset, tangent, i) {
  const x = tangent.getX(i),
    y = tangent.getY(i),
    z = tangent.getZ(i),
    w = tangent.getW(i);
  const length = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!(length > 0 && Number.isFinite(length) && Math.abs(w) === 1))
    fail('anisotropy needs a finite nonzero tangent with handedness +1 or -1');
  const u = z < 0 ? (1 - Math.abs(y) / length) * (x < 0 ? -1 : 1) : x / length;
  const v = z < 0 ? (1 - Math.abs(x) / length) * (y < 0 ? -1 : 1) : y / length;
  const nx = data[offset],
    ny = data[offset + 1],
    nz = data[offset + 2];
  const norm = Math.hypot(nx, ny, nz);
  data[offset] = nx / norm + (nz < 0 ? -4 : 4);
  data[offset + 1] = ny / norm;
  data[offset + 2] =
    0x800000 |
    (w < 0 ? 0x400000 : 0) |
    (channel(v * 0.5 + 0.5, 2047) << 11) |
    channel(u * 0.5 + 0.5, 2047);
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

// Sample the dimensions at upload time. The application can replace or
// resize a map while its previous revision still belongs to a hidden draw.
function uploadedSize(batch, data, indices, map, mesh) {
  const image = map?.image;
  batch.vertexBytes = data.byteLength;
  batch.baseBytes = image?.width && image.height ? 4 * image.width * image.height : 0;
  batch.indexBytes = indices.byteLength;
  batch.instanceCapacity = 0;
  batch.staticMesh =
    !batch.screen &&
    !batch.shade &&
    !hasPose(mesh) &&
    mesh.geometry === batch.source &&
    (!mesh.isInstancedMesh || batch.owners.has(mesh));
}

// A solid batch owns its last successful upload. Keep the actual attribute
// and array identity as well as the revision. Replacing an array or changing
// its layout is observable even when the old and new version numbers match.
function attribute(a) {
  return a && {
    source: a,
    version: a.version,
    array: a.array,
    count: a.count,
    size: a.itemSize,
    normalized: a.normalized,
  };
}

// Keep the same layout invalidation on the general path, including
// interleaved attributes whose storage and stride live on the parent.
function appendLayout(stamp, a) {
  if (a) stamp.push(a.array, a.count, a.itemSize, a.normalized, a.offset, a.data?.stride);
}

function matches(saved, a) {
  if (!a) return !saved;
  return (
    saved?.source === a &&
    saved.version === a.version &&
    saved.array === a.array &&
    saved.count === a.count &&
    saved.size === a.itemSize &&
    saved.normalized === a.normalized
  );
}

export function geometry(backend, batch, mesh, material, start, count, images, counters) {
  let g = batch.source;
  if (mesh[quads]) return images.points(backend, batch, mesh[quads], material.map, counters);
  const ix = g.index;
  let { position: p, normal: n, uv } = g.attributes;
  const rgb = material.vertexColors ? g.attributes.color : undefined;
  // A procedural node can read UV0 without sampling any texture.
  const nodeUV = rgb && uv && material.tideReadsUV;
  const solid =
    !nodeUV && !batch.surface && !batch.shade && !material.map && !material.aoMap &&
    !(material.anisotropy > 0) && !hasPose(mesh) && ix?.usage !== DynamicDrawUsage &&
    !p.data && !n?.data && !uv?.data && !ix?.data && !rgb?.data;
  const saved = batch.geometry;
  if (
    solid && saved?.solid &&
    saved.start === start && saved.count === count && saved.hdr === batch.hdr &&
    saved.generateNormals === (!n && !material.isMeshBasicMaterial) &&
    matches(saved.position, p) && matches(saved.normal, n) &&
    matches(saved.uv, uv) && matches(saved.index, ix) && matches(saved.color, rgb)
  ) {
    counters.geometryReused++;
    return false;
  }
  const sampledAO = fragmentAO(material, backend);
  const secondaryAO = sampledAO?.channel === 1;
  const tangent = material.anisotropy > 0 && !material.flatShading && g.attributes.tangent;
  const map = material.map,
    mapped =
      map ||
      nodeUV ||
      (batch.surface &&
        (visitFactors(material) ||
          material.normalMap ||
          material.bumpMap ||
          material.specularMap ||
          material.emissiveMap ||
          material.alphaMap ||
          (material.anisotropy > 0 && !tangent) ||
          (material.clearcoat > 0 && material.clearcoatNormalMap) ||
          (sampledAO && !secondaryAO)));
  if (rgb && ((rgb.itemSize !== 3 && rgb.itemSize !== 4) || rgb.count !== p.count))
    fail('expected RGB vertex colors matching position count');
  if (map?.matrixAutoUpdate && !batch.surface) map.updateMatrix();
  const ao = sampledAO ? null : activeAO(material);
  const aoUV = secondaryAO
    ? g.attributes.uv1
    : ao && g.attributes[ao.channel ? 'uv' + ao.channel : 'uv'];
  if (secondaryAO && (!aoUV || rgb)) fail('UV1 aoMap requires uv1 and an unused vertex color lane');
  if (tangent && (secondaryAO || rgb || ao || hasPose(mesh)))
    fail(
      'anisotropy with authored tangents requires a static mesh without UV1 AO or vertex colors',
    );
  if (tangent && (tangent.itemSize !== 4 || tangent.count !== p.count))
    fail('anisotropy needs a vec4 tangent matching position count');
  if (ao?.matrixAutoUpdate) ao.updateMatrix();
  // Frequently rewritten triangle lists retain a stable vertex addressing
  // scheme. Sparse static ranges still benefit from compact vertex remapping.
  const dynamic =
    ix?.usage === DynamicDrawUsage &&
    backend.update_indices &&
    p.count <= 1048576 &&
    !!n &&
    !hasPose(mesh);
  // Separate layouts force a miss when changing shading or animation paths.
  const stamp = solid ? {
    solid: true,
    start, count, hdr: batch.hdr,
    generateNormals: !n && !material.isMeshBasicMaterial,
    position: attribute(p),
    normal: attribute(n),
    uv: attribute(uv),
    index: attribute(ix),
    color: attribute(rgb),
  } : [
    p,
    version(p),
    n,
    version(n),
    tangent,
    version(tangent),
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
    map?.source,
    map?.source?.version,
    sceneMipFlags(map, backend, batch),
    map?.image,
    map?.image?.width,
    map?.image?.height,
    batch.surface ? false : map?.flipY,
    ...(batch.surface ? [] : map?.matrix.elements || []),
    ao,
    ao?.version,
    ao?.source?.version,
    ao?.image,
    aoUV,
    version(aoUV),
    ao ? material.aoMapIntensity : 0,
    ao?.flipY,
    ...(ao?.matrix.elements || []),
  ];
  if (!solid) {
    appendLayout(stamp, p);
    appendLayout(stamp, n);
    appendLayout(stamp, uv);
    appendLayout(stamp, rgb);
    appendLayout(stamp, tangent);
    if (aoUV !== uv) appendLayout(stamp, aoUV);
    appendLayout(stamp, ix);
    stamp.push(!n && !material.isMeshBasicMaterial);
  }
  const gpuSkin = !solid && !secondaryAO && skinStream(mesh, backend, material, stamp, version);
  if (gpuSkin) batch.pose = null;
  else if (!solid && hasPose(mesh)) appendPose(mesh, stamp, version);
  if (!solid && unchanged(batch.geometry, stamp)) {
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
      batch.indexBytes = Math.max(batch.indexBytes, indices.byteLength);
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
    ((ao || secondaryAO) && (!aoUV || aoUV.itemSize !== 2 || aoUV.count !== p.count))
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
    !tangent &&
    rgb?.itemSize !== 4 &&
    !batch.shade &&
    !mapped &&
    !ao &&
    !secondaryAO &&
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
    // If an upload fails, the backend may no longer hold the old revision.
    batch.geometry = null;
    images.upload(backend, batch, packed.data, packed.indices, map, counters);
    uploadedSize(batch, packed.data, packed.indices, map, mesh);
    batch.state = null;
    batch.poseState = null;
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
    if (tangent) {
      packTangent(data, o + 3, tangent, i);
    } else if (secondaryAO) {
      // The two 12-bit UNORM coordinates fit exactly in one f32. The
      // material still owns the affine transform and the full GPU sampler.
      const u = aoUV.getX(i),
        v = aoUV.getY(i);
      if (!(Math.abs(u) <= 1024 && Math.abs(v) <= 1024))
        fail('UV1 aoMap coordinates must be within 1024 tiles');
      // Keep integer tiles as multiples of four in XY. This preserves
      // interpolation across seams, including negative and repeating UVs.
      const a = Math.floor(u),
        b = Math.floor(v);
      const offset = 8 + 4 * (a < 0 ? -2 * a - 1 : 2 * a);
      const x = data[o + 3],
        y = data[o + 4],
        z = data[o + 5],
        length = Math.hypot(x, y, z);
      data[o + 3] = x / length + (z < 0 ? -offset : offset);
      data[o + 4] = y / length + b * 4;
      data[o + 5] = channel(u - a, 4095) | (channel(v - b, 4095) << 12);
    } else if (rgb || sample) {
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
    uploadedSize(batch, data, indices, map, mesh);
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
  batch.poseState = null;
  if (gpuSkin) syncPose(mesh, batch, backend, counters, restPose(mesh, data, vertices));
  else batch.palette = null;
  batch.geometry = stamp;
  batch.indexVersion = version(ix);
  batch.indexStart = start;
  batch.triangles = count / 3;
  return true;
}

const emptyParent = new Float64Array(0);

function isIdentityMatrix(m) {
  return (
    m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 0 &&
    m[4] === 0 && m[5] === 1 && m[6] === 0 && m[7] === 0 &&
    m[8] === 0 && m[9] === 0 && m[10] === 1 && m[11] === 0 &&
    m[12] === 0 && m[13] === 0 && m[14] === 0 && m[15] === 1
  );
}

function trySyncPoses(backend, batch, slot, counters) {
  const objects = batch.objects;
  const n = objects.length;
  const first = objects[0];
  if (!first.__tidePose || !isFreshWebPose(first)) return -1;
  const sharedParent = first.parent;
  for (let i = 1; i < n; i++) {
    const o = objects[i];
    if (!o.__tidePose || o.parent !== sharedParent || !isFreshWebPose(o)) return -1;
  }
  const parentElements = sharedParent?.matrixWorld?.elements;
  const useParent = parentElements && !isIdentityMatrix(parentElements);
  // A 128-byte f64 parent header only saves transfer bytes when at least two
  // objects share it (128 + 4n + 12 < 76n for n >= 2).
  if (useParent && n < 2) return -1;
  let poseIds = batch.poseIds;
  let changed = batch.poseState?.slot !== slot || poseIds?.length !== n;
  if (!poseIds || poseIds.length !== n) poseIds = batch.poseIds = new Uint32Array(n);
  let poseRevs = batch.poseRevs;
  if (!poseRevs || poseRevs.length !== n) poseRevs = batch.poseRevs = new Float64Array(n);
  let uniform = true;
  const c0 = batch.white ? white : (batch.override ?? first.material).color;
  const r0 = Math.fround(c0.r), g0 = Math.fround(c0.g), b0 = Math.fround(c0.b);
  if (batch.colors?.length !== n * 3) batch.colors = new Float32Array(n * 3);
  const colors = batch.colors;
  for (let i = 0, k = 0; i < n; i++) {
    const o = objects[i];
    const id = o.__tidePose;
    const rev = webPoseRevision(o);
    if (poseIds[i] !== id || poseRevs[i] !== rev) {
      poseIds[i] = id;
      poseRevs[i] = rev;
      changed = true;
    }
    const c = batch.white ? white : (batch.override ?? o.material).color;
    const r = Math.fround(c.r), g = Math.fround(c.g), b = Math.fround(c.b);
    if (r !== r0 || g !== g0 || b !== b0) uniform = false;
    if (colors[k] !== r || colors[k + 1] !== g || colors[k + 2] !== b) {
      colors[k] = r;
      colors[k + 1] = g;
      colors[k + 2] = b;
      changed = true;
    }
    k += 3;
  }
  let parent = emptyParent;
  if (useParent) {
    parent = batch.poseParent ??= new Float64Array(16);
    for (let i = 0; i < 16; i++) {
      if (parent[i] !== parentElements[i]) {
        parent[i] = parentElements[i];
        changed = true;
      }
    }
  } else if (batch.poseState?.hasParent) {
    changed = true;
  }
  if (!changed) return 0;
  batch.state = null;
  batch.poseState = null;
  let colorPacket;
  if (uniform) {
    colorPacket = batch.poseColor ??= new Float32Array(3);
    colorPacket[0] = r0;
    colorPacket[1] = g0;
    colorPacket[2] = b0;
  } else {
    colorPacket = colors;
  }
  counters.transferCalls++;
  counters.transferBytes += parent.byteLength + poseIds.byteLength + colorPacket.byteLength;
  const bytes = backend.sync_poses(batch.id, slot, parent, poseIds, colorPacket);
  batch.poseState = { slot, hasParent: !!useParent };
  return bytes;
}

export function sync(backend, batch, slot, counters) {
  const mesh = batch.objects[0];
  if (mesh.isInstancedMesh) {
    const { count, instanceMatrix: m, instanceColor: c, matrixWorld: world } = mesh;
    if (!Number.isSafeInteger(count) || count < 0 || count > m.count || (c && c.count < count))
      fail('InstancedMesh.count exceeds buffer capacity');
    const storage = world.__tideMatrixStorage;
    const matrix = storage ?? world.elements;
    if (mesh[instanceSource]) {
      return submitInstances(groupedSource(batch), backend, batch, slot, counters, matrix);
    }
    if (batch.instancePalette) {
      const colors = batch.instancePalette;
      const layout = [mesh, count, m, m.array, m.version, ...matrix];
      if (unchanged(batch.state?.instanceLayout, layout) && unchanged(batch.state.colors, colors))
        return 0;
      const transforms = m.array.subarray(0, count * 16);
      counters.transferCalls++;
      counters.transferBytes += 4 * (matrix.length + transforms.length + colors.length);
      const bytes = backend.sync(batch.id, 255, matrix, transforms, colors);
      batch.state = { instanceLayout: layout, colors };
      return bytes;
    }
    // The renderer owns the last accepted world matrices and packed tints.
    // Reuse a channel only for the same layout, slot and parent transform.
    const state = batch.state;
    const cached = state?.layout;
    // Only the native matrix owner can certify that the parent transform
    // did not change. Public arrays have no write barrier.
    const serial = storage?.__tideMatrixStamp;
    const previous =
      cached && cached[0] === mesh && cached[1] === slot && cached[2] === count &&
      cached[3] === m && cached[4] === m.array && cached[5] === c && cached[6] === c?.array &&
      ((serial && serial === state.serial) || sameMatrix(cached, 7, matrix)) ? state : null;
    const moved = !previous || previous.matrixVersion !== m.version;
    const tinted = !previous || previous.colorVersion !== c?.version;
    if (!moved && !tinted) {
      state.serial = serial;
      return 0;
    }
    const partial = count > 0 && c && moved !== tinted && backend.sync_channel;
    const transforms = !partial || moved ? m.array.subarray(0, count * 16) : none;
    const colors = c && (!partial || tinted) ? c.array.subarray(0, count * 3) : none;
    const parent = partial ? (moved ? Float32Array.from(matrix) : none) : matrix;
    counters.transferCalls++;
    counters.transferBytes += 4 * (parent.length + transforms.length + colors.length);
    const bytes = partial
      ? backend.sync_channel(batch.id, parent, transforms, colors)
      : backend.sync(batch.id, slot, parent, transforms, colors);
    const layout = previous ? cached : [mesh, slot, count, m, m.array, c, c?.array, ...matrix];
    batch.state = { layout, serial, matrixVersion: m.version, colorVersion: c?.version };
    return bytes;
  }
  if (backend.sync_poses && counters.matrixPath === 'js' && counters.poseResolved > 0) {
    const direct = trySyncPoses(backend, batch, slot, counters);
    if (direct >= 0) return direct;
  }
  batch.poseState = null;
  const length = batch.objects.length * 16;
  let changed = batch.state !== slot || batch.matrices?.length !== length;
  if (batch.matrices?.length !== length) batch.matrices = new Float32Array(length);
  if (batch.colors?.length !== batch.objects.length * 3)
    batch.colors = new Float32Array(batch.objects.length * 3);
  let j = 0,
    k = 0;
  for (const object of batch.objects) {
    const color = batch.white ? white : (batch.override ?? object.material).color;
    const r = Math.fround(color.r), g = Math.fround(color.g), b = Math.fround(color.b);
    if (batch.colors[k] !== r || batch.colors[k + 1] !== g || batch.colors[k + 2] !== b) changed = true;
    batch.colors[k++] = r;
    batch.colors[k++] = g;
    batch.colors[k++] = b;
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
