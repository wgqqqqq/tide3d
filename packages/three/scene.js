// The host keeps ownership of its graph, raycaster, controls and animation.
// Only versioned vertex data and changed instance streams cross the Wasm boundary.
import { Color, Matrix4, Vector2, Vector3, WebGLCoordinateSystem } from './three.core.js';
import { appendPose, hasPose, posedGeometry } from './skin.js';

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

// Preserve the 32-byte vertex layout on every backend. On untextured
// geometry the two unused UV floats can each represent a 24-bit integer.
function channel(v, clamp) {
  if (clamp) v = Math.max(0, Math.min(1, v));
  if (!(v >= 0 && v <= 1)) fail('vertex colors require linear channels in [0, 1]');
  return Math.round(v * 65535);
}

function geometry(backend, batch, mesh, material, start, count) {
  let g = mesh.geometry;
  const map = material.map,
    ix = g.index;
  let { position: p, normal: n, uv } = g.attributes;
  const rgb = material.vertexColors ? g.attributes.color : undefined;
  if (rgb && (map || rgb.itemSize !== 3 || rgb.count !== p.count))
    fail('expected untextured RGB vertex colors matching position count');
  if (map?.matrixAutoUpdate) map.updateMatrix();
  const stamp = [
    p,
    version(p),
    n,
    version(n),
    uv,
    version(uv),
    rgb,
    version(rgb),
    !!material.diagnostic,
    ix,
    version(ix),
    start,
    count,
    map,
    map?.version,
    map?.image,
    map?.flipY,
    ...(map?.matrix.elements || []),
  ];
  if (hasPose(mesh)) appendPose(mesh, stamp, version);
  if (unchanged(batch.geometry, stamp)) return false;
  if (
    p.itemSize !== 3 ||
    (n && (n.itemSize !== 3 || n.count !== p.count)) ||
    (uv && (uv.itemSize !== 2 || uv.count !== p.count))
  )
    fail('invalid position, normal or UV attribute');
  if (map && !uv) fail('mapped materials need UVs');
  if (
    map &&
    (map.isCubeTexture || map.isCompressedTexture || map.isVideoTexture || map.channel !== 0)
  )
    fail('only ordinary 2D color maps on UV0 are supported');
  if (hasPose(mesh)) {
    g = posedGeometry(mesh, batch);
    p = g.attributes.position;
    n = g.attributes.normal;
  }
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) indices[i] = ix ? ix.getX(start + i) : start + i;
  // Match flat triangles when the source omits normals, without editing it.
  let normals = n;
  if (!n && !material.isMeshBasicMaterial) {
    const copy = g.clone();
    copy.computeVertexNormals();
    normals = copy.attributes.normal;
  }
  const data = new Float32Array(p.count * 8),
    coord = new Vector2();
  for (let i = 0; i < p.count; i++) {
    const o = i * 8;
    data[o] = p.getX(i);
    data[o + 1] = p.getY(i);
    data[o + 2] = p.getZ(i);
    if (normals) {
      data[o + 3] = normals.getX(i);
      data[o + 4] = normals.getY(i);
      data[o + 5] = normals.getZ(i);
    }
    if (!data[o + 3] && !data[o + 4] && !data[o + 5]) data[o + 5] = 1;
    if (rgb) {
      const blue = channel(rgb.getZ(i), material.diagnostic);
      data[o + 6] = channel(rgb.getX(i), material.diagnostic) | ((blue & 255) << 16);
      data[o + 7] = channel(rgb.getY(i), material.diagnostic) | ((blue >> 8) << 16);
    } else if (uv) {
      coord.fromBufferAttribute(uv, i);
      if (map) coord.applyMatrix3(map.matrix);
      data[o + 6] = coord.x;
      data[o + 7] = map?.flipY ? 1 - coord.y : coord.y;
    }
  }
  backend.upload(batch.id, data, indices, ...pixels(map));
  batch.geometry = stamp;
  batch.state = null;
  batch.triangles = count / 3;
  return true;
}

function sync(backend, batch, slot) {
  const mesh = batch.objects[0];
  if (mesh.isInstancedMesh) {
    const { count, instanceMatrix: m, instanceColor: c, matrixWorld: world } = mesh;
    if (!Number.isSafeInteger(count) || count < 0 || count > m.count || (c && c.count < count))
      fail('InstancedMesh.count exceeds buffer capacity');
    const state = [slot, count, m, m.version, c, c?.version, ...world.elements];
    if (unchanged(batch.state, state)) return 0;
    const bytes = backend.sync(
      batch.id,
      slot,
      world.elements,
      m.array.subarray(0, count * 16),
      c ? c.array.subarray(0, count * 3) : none,
    );
    batch.state = state;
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
    const color = (batch.override ?? object.material).color;
    for (const component of [color.r, color.g, color.b]) {
      const value = Math.fround(component);
      if (batch.colors[k] !== value) changed = true;
      batch.colors[k++] = value;
    }
    const elements = object.matrixWorld.elements;
    for (let i = 0; i < 16; i++) {
      const v = Math.fround(elements[i]);
      if (batch.matrices[j] !== v) changed = true;
      batch.matrices[j++] = v;
    }
  }
  if (!changed) return 0;
  batch.state = null;
  const bytes = backend.sync(batch.id, slot, none, batch.matrices, batch.colors);
  batch.state = slot;
  return bytes;
}

function materialRow(m, instanced) {
  if (
    m.transparent ||
    m.opacity !== 1 ||
    m.alphaTest ||
    m.wireframe ||
    m.normalMap ||
    m.roughnessMap ||
    m.metalnessMap ||
    m.envMap ||
    m.alphaMap ||
    m.emissiveMap ||
    m.displacementMap ||
    m.side === 1 ||
    m.depthTest === false ||
    m.depthWrite === false
  )
    fail('unsupported material flags or maps on ' + m.type);
  let kind;
  if (m.isMeshBasicMaterial) kind = 0;
  else if (m.isMeshLambertMaterial) kind = 1;
  else if (m.isMeshToonMaterial) kind = 2;
  else if (m.isMeshPhongMaterial || (m.isMeshStandardMaterial && !m.isMeshPhysicalMaterial))
    kind = 3;
  else fail('unsupported material ' + m.type);
  const rough = m.roughness ?? (m.isMeshPhongMaterial ? Math.sqrt(2 / (m.shininess + 2)) : 1);
  return [
    instanced ? m.color.r : 1,
    instanced ? m.color.g : 1,
    instanced ? m.color.b : 1,
    kind,
    m.metalness ?? 0,
    rough,
    m.emissive?.getHex() ?? 0,
    m.emissiveIntensity ?? 0,
  ];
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

function viewData(scene, camera, background, lights, shadows) {
  const clip = clipMatrix(camera);
  const eye = new Vector3().setFromMatrixPosition(camera.matrixWorld);
  const fog = scene.fog;
  if (
    scene.environment ||
    (scene.background && !scene.background.isColor) ||
    (fog && !fog.isFog && !fog.isFogExp2)
  )
    fail('only solid backgrounds, Fog and FogExp2 are supported');
  if (fog?.isFogExp2 && (!Number.isFinite(fog.density) || fog.density < 0))
    fail('FogExp2 density must be finite and nonnegative');
  if (fog?.isFog && !(fog.far > 0)) fail('Fog far must be positive');
  const data = [
    ...clip,
    eye.x,
    eye.y,
    eye.z,
    scene.background?.getHex() ?? background,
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
  let sun = false,
    hemi = false;
  for (const light of lights) {
    const color = light.color.getHex(),
      intensity = light.intensity;
    const pos = new Vector3().setFromMatrixPosition(light.matrixWorld);
    if (light.isAmbientLight) ambient.add(light.color.clone().multiplyScalar(intensity));
    else if (light.isDirectionalLight) {
      if (sun) fail('use at most one directional light');
      sun = true;
      if (light.target.parent === null && light.target.matrixWorldAutoUpdate)
        light.target.updateMatrixWorld();
      const d = pos.sub(new Vector3().setFromMatrixPosition(light.target.matrixWorld)).normalize();
      if (!d.lengthSq()) fail('directional light coincides with target');
      data.splice(22, 5, color, intensity, d.x, d.y, d.z);
      if (shadows && light.castShadow) {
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
    } else if (light.isPointLight) {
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

export class SceneSync {
  #batches = new Map();
  #id = 0;
  draw(backend, scene, camera, width, height, background, info, shadowMap, diagnostics = false) {
    const diagnostic = diagnostics ? { skipped: 0, simplified: 0 } : null;
    const shadows = shadowMap?.enabled === true;
    if (!scene?.isObject3D || !camera?.isCamera) fail('render expects an Object3D and Camera');
    if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    const slots = new Map(),
      materialKeys = new Map(),
      palette = [],
      lights = [];
    for (const b of this.#batches.values()) b.objects.length = 0;
    scene.traverseVisible((object) => {
      if (!object.layers.test(camera.layers)) return;
      if (object.isLight) {
        lights.push(object);
        return;
      }
      if (!object.isMesh) {
        if (diagnostic && (object.isLine || object.isPoints || object.isSprite)) {
          diagnostic.skipped++;
          return;
        }
        if (object.isLine || object.isPoints || object.isSprite)
          fail('unsupported drawable ' + object.type);
        return;
      }
      if (object.isBatchedMesh || (object.isInstancedMesh && object.morphTexture))
        fail('batched meshes and instanced morph targets are unsupported');
      let m = scene.overrideMaterial ?? object.material;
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
      if (!m.visible || (object.isInstancedMesh && object.count === 0)) return;
      const g = object.geometry;
      if (!g.attributes.position) return;
      const range = g.drawRange,
        start = range.start;
      const available = (g.index?.count ?? g.attributes.position.count) - start;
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
      const colored = m.vertexColors && !!g.attributes.color;
      const materialKey = object.isInstancedMesh || shadowFlags || colored ? object : m;
      let style = materialKeys.get(materialKey);
      if (style === undefined) {
        const row = materialRow(m, object.isInstancedMesh);
        row[3] |= shadowFlags | (colored ? 16 : 0);
        style = row.join(',');
        materialKeys.set(materialKey, style);
        if (!slots.has(style)) {
          if (slots.size >= 255) fail('at most 255 visible material variants per frame');
          slots.set(style, slots.size);
          palette.push(...row);
        }
      }
      // Identical source geometry may have many independent skeletons and morph poses.
      const batchKey = object.isInstancedMesh || hasPose(object) ? 'o' + object.id : style;
      const key = g.id + ':' + (m.map?.id ?? '-') + ':' + batchKey;
      let b = this.#batches.get(key);
      if (!b) {
        b = { id: ++this.#id, objects: [] };
        this.#batches.set(key, b);
      }
      if (!b.objects.length) {
        b.start = start;
        b.count = count;
        b.material = m;
        b.override = scene.overrideMaterial;
        b.slot = slots.get(style);
      }
      b.objects.push(object);
    });
    const view = viewData(scene, camera, background, lights, shadows);
    let bytes = 0,
      triangles = 0,
      uploads = 0;
    for (const [key, b] of this.#batches) {
      if (!b.objects.length) {
        backend.remove(b.id);
        this.#batches.delete(key);
        continue;
      }
      const mesh = b.objects[0];
      if (geometry(backend, b, mesh, b.material, b.start, b.count)) uploads++;
      bytes += sync(backend, b, b.slot);
      triangles += b.triangles * (mesh.isInstancedMesh ? mesh.count : b.objects.length);
    }
    if (!backend.render(width, height, view, palette)) return;
    info.render.frame++;
    info.render.calls = backend.draws();
    info.render.triangles = triangles;
    info.tide = {
      path: backend.path(),
      instances: backend.instances(),
      visibilityDispatches: backend.dispatches(),
      instanceBytes: bytes,
      geometryUploads: uploads,
      adapter: backend.adapter(),
      ...(diagnostic ? { diagnostics: diagnostic } : {}),
    };
  }
}
