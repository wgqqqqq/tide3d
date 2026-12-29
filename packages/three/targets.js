// The render-target path supports MeshBasicMaterial and a subset of GLSL ES
// ShaderMaterial. Naga validates both stages. Keep geometry, texture and
// program handles persistent, with one command stream per render() pass.
import { Visibility } from './visibility.js';
import { TransformSync } from './tree.js';
import {
  BufferAttribute,
  RGBAFormat,
  Frustum,
  HalfFloatType,
  Matrix4,
  NearestFilter,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
  Vector3,
} from './three.core.js';

const empty = new Uint8Array(0);
const requireValue = (ok, message) => {
  if (!ok) throw Error('Tide3D render targets: ' + message);
};
export function validateTarget(t) {
  requireValue(
    t?.isWebGLRenderTarget &&
      !t.isWebGLCubeRenderTarget &&
      !t.isWebGL3DRenderTarget &&
      !t.isWebGLArrayRenderTarget &&
      t.textures.length === 1 &&
      !t.samples &&
      !t.depthTexture &&
      !t.stencilBuffer &&
      t.texture.format === RGBAFormat &&
      [HalfFloatType, UnsignedByteType].includes(t.texture.type) &&
      !t.scissorTest,
    'expected default render target or a single-sample 2D RGBA target',
  );
  requireValue(
    t.viewport.x === 0 &&
      t.viewport.y === 0 &&
      t.viewport.z === t.width &&
      t.viewport.w === t.height &&
      t.width > 0 &&
      t.height > 0,
    'only full, non-empty targets are supported',
  );
}
// Full-scene camera renders require the lighting/material pipeline. A
// ShaderMaterial-only composition chain retains its own GLSL pass path.
export function requiresScenePass(scene) {
  let found = false;
  scene.traverseVisible((o) => {
    const m = scene.overrideMaterial ?? o.material;
    if (!m?.visible) return;
    if (o.isPoints || o.isLine || (o.isMesh && !m.isShaderMaterial && !m.isMeshBasicMaterial))
      found = true;
  });
  return found;
}
export function readsTarget(scene) {
  let found = false;
  scene.traverseVisible((o) => {
    const m = scene.overrideMaterial ?? o.material;
    if (
      m?.map?.isRenderTargetTexture ||
      (m?.uniforms && Object.values(m.uniforms).some((u) => u?.value?.isRenderTargetTexture))
    )
      found = true;
  });
  return found;
}
function basic(m, instanced, screen) {
  // The linear output of an sRGB UI texture must be encoded once when
  // composing directly to the display. Intermediate targets stay linear.
  const encode = screen && m.toneMapped === false && m.map?.colorSpace === SRGBColorSpace;
  return {
    uniforms: { tint: { value: m.color }, opacity: { value: m.opacity }, map: { value: m.map } },
    vertexShader:
      'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*' +
      (instanced ? 'instanceMatrix*' : '') +
      'vec4(position,1.0);}',
    fragmentShader:
      'varying vec2 vUv;uniform vec3 tint;uniform float opacity;' +
      (m.map ? 'uniform sampler2D map;' : '') +
      'void main(){vec4 pixel=vec4(tint,opacity)' +
      (m.map ? '*texture2D(map,vUv)' : '') +
      (encode
        ? ';vec3 c=max(pixel.rgb,vec3(0.0));vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;' +
          'pixel.rgb=mix(c*12.92,high,step(vec3(0.0031308),c))'
        : '') +
      ';gl_FragColor=pixel;}',
  };
}
const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
const swizzle = { float: '.x', vec2: '.xy', vec3: '.xyz', vec4: '' };
const declaration = /\buniform\s+(\w+)\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?\s*;/g;
function translate(m) {
  const clean = (s) =>
    s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/precision\s+\w+\s+float\s*;/g, '');
  let vs = clean(m.vertexShader),
    fs = clean(m.fragmentShader);
  const attrs = new Map([
      ['position', 3],
      ['normal', 3],
      ['uv', 2],
    ]),
    varying = new Map(),
    uniforms = new Map(),
    samplers = [];
  let header = '#version 450\n';
  for (const [k, v] of Object.entries(m.defines ?? {}))
    if (v !== false) header += '#define ' + k + ' ' + v + '\n';
  function vary(source, io) {
    return source.replace(/\bvarying\s+(\w+)\s+(\w+)\s*;/g, (_, type, name) => {
      if (!varying.has(name)) varying.set(name, varying.size);
      return 'layout(location=' + varying.get(name) + ') ' + io + ' ' + type + ' ' + name + ';';
    });
  }
  vs = vary(vs, 'out').replace(/\battribute\s+(\w+)\s+(\w+)\s*;/g, (_, type, name) => {
    requireValue(widths[type] && !attrs.has(name), 'unsupported attribute ' + name);
    attrs.set(name, widths[type]);
    return '';
  });
  fs = vary(fs, 'in');
  const matrices = [
    'modelMatrix',
    'viewMatrix',
    'projectionMatrix',
    'modelViewMatrix',
    'normalMatrix',
  ];
  let slots = 21;
  const extract = (_, type, name, n) => {
    if (type === 'sampler2D') {
      if (!samplers.includes(name)) samplers.push(name);
    } else if (!uniforms.has(name)) {
      requireValue(widths[type] && (!n || Number(n) <= 256), 'unsupported uniform ' + name);
      uniforms.set(name, { type, n: Number(n) || 1, slot: slots, array: !!n });
      slots += Number(n) || 1;
    }
    return '';
  };
  vs = vs.replace(declaration, extract);
  fs = fs.replace(declaration, extract);
  requireValue(slots <= 4096 && samplers.length <= 8, 'uniform limit exceeded');
  header += 'layout(set=0,binding=0,std140) uniform TideBlock {vec4 tideU[' + slots + '];};\n';
  matrices.forEach((key, i) => {
    const parts = Array.from(
      { length: i === 4 ? 3 : 4 },
      (_, j) => 'tideU[' + (i * 4 + j) + ']' + (i === 4 ? '.xyz' : ''),
    );
    header += '#define ' + key + ' ' + (i === 4 ? 'mat3' : 'mat4') + '(' + parts.join(',') + ')\n';
  });
  header += '#define cameraPosition tideU[20].xyz\n';
  for (const [key, { slot, type, array }] of uniforms) {
    if (array) {
      const sub = (source) =>
        source.replace(
          new RegExp('\\b' + key + '\\s*\\[([^\\]]+)\\]', 'g'),
          'tideU[' + slot + '+($1)]' + swizzle[type],
        );
      vs = sub(vs);
      fs = sub(fs);
    } else header += '#define ' + key + ' tideU[' + slot + ']' + swizzle[type] + '\n';
  }
  samplers.forEach((name, i) => {
    header +=
      'layout(set=0,binding=' +
      (i * 2 + 1) +
      ') uniform texture2D tideT' +
      i +
      ';\n' +
      'layout(set=0,binding=' +
      (i * 2 + 2) +
      ') uniform sampler tideS' +
      i +
      ';\n';
    const t = m.uniforms[name]?.value;
    const texcoord = t?.isRenderTargetTexture || t?.flipY ? 'vec2(tc.x,1.0-tc.y)' : 'tc';
    header +=
      'vec4 tideRead' +
      i +
      '(vec2 tc){return textureLod(sampler2D(tideT' +
      i +
      ',tideS' +
      i +
      '),' +
      texcoord +
      ',0.0);}\n';
    const sample = (source) =>
      source.replace(
        new RegExp('\\btexture(?:2D)?\\s*\\(\\s*' + name + '\\s*,', 'g'),
        'tideRead' + i + '(',
      );
    vs = sample(vs);
    fs = sample(fs);
  });
  const attrDecl = [...attrs]
    .map(
      ([key, w], i) =>
        'layout(location=' + i + ') in ' + (w === 1 ? 'float' : 'vec' + w) + ' ' + key + ';',
    )
    .join('\n');
  const instances = [0, 1, 2, 3]
    .map((i) => 'layout(location=' + (8 + i) + ') in vec4 tideI' + i + ';')
    .join('\n');
  const vertex =
    header +
    attrDecl +
    '\n' +
    instances +
    '\n#define instanceMatrix mat4(tideI0,tideI1,tideI2,tideI3)\n' +
    vs.replace(/\bvoid\s+main\s*\(/, 'void tideMain(') +
    '\nvoid main(){ tideMain(); gl_Position.z=(gl_Position.z+gl_Position.w)*0.5; }';
  const fragment =
    header +
    'layout(location=0) out vec4 tideColor;\n' +
    fs.replace(/\bgl_FragColor\b/g, 'tideColor');
  return { attrs, uniforms, samplers, slots, vertex, fragment };
}
function pixels(t) {
  const { width: w, height: h, data } = t.image;
  if (data) return data;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(t.image, 0, 0, w, h);
  return new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer);
}
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const identity = new Float32Array(new Matrix4().elements);
const eye = new Vector3();
const noMap = { image: { width: 1, height: 1, data: new Uint8Array(4) }, version: 0 };
export class TargetPasses {
  counters = { textureUploads: 0, textureBytes: 0, transferCalls: 0 };
  #tree = new TransformSync();
  #visibility = new Visibility();
  #uniforms = new Float32Array(1024);
  #next = 0;
  #screen = {};
  #cache = new WeakMap();
  #dispose = new Set();
  #programs = new Map();
  #materialPrograms = new WeakMap();
  #frustum = new Frustum();
  #clip = new Matrix4();
  constructor(backend) {
    this.backend = backend;
    requireValue(backend.target_draw, 'this host does not expose target passes');
    this.identity = ++this.#next;
    backend.target_buffer(this.identity, bytes(identity));
  }
  dispose() {
    for (const fn of this.#dispose) fn();
    this.#programs.clear();
  }
  #record(owner) {
    let entry = this.#cache.get(owner);
    if (!entry) {
      entry = { handles: [] };
      this.#cache.set(owner, entry);
      if (owner.addEventListener) {
        const release = () => {
          owner.removeEventListener('dispose', release);
          for (const id of entry.handles) this.backend.target_release(id);
          this.#dispose.delete(release);
          this.#cache.delete(owner);
        };
        owner.addEventListener('dispose', release);
        this.#dispose.add(release);
      }
    }
    return entry;
  }
  #id(entry) {
    const id = ++this.#next;
    entry.handles.push(id);
    return id;
  }
  #image(t, target = null) {
    if (!target && t.isRenderTargetTexture) {
      const record = this.#cache.get(t.renderTarget);
      requireValue(record?.texture === t, 'render target texture sampled before rendering');
      return record.id;
    }
    const record = this.#record(target ?? t);
    if (record.id && record.version === t.version && record.texture === t) return record.id;
    const id = record.id ?? this.#id(record),
      { width, height } = t.image;
    const flags =
      (target ? 1 : 0) |
      (t.type === HalfFloatType ? 2 : 0) |
      (target?.depthBuffer ? 4 : 0) |
      (t.magFilter === NearestFilter ? 8 : 0) |
      (t.wrapS === RepeatWrapping ? 16 : 0) |
      (t.colorSpace === SRGBColorSpace ? 32 : 0);
    const data = target ? empty : pixels(t);
    this.backend.target_image(id, width, height, flags, data);
    Object.assign(record, { id, version: t.version, texture: t });
    this.counters.textureUploads += target ? 0 : 1;
    this.counters.textureBytes += data.byteLength;
    this.counters.transferCalls++;
    return id;
  }
  attachment(target) {
    validateTarget(target);
    return this.#image(target.texture, target);
  }
  clear(target, canvas, color) {
    const id = target ? this.attachment(target) : 0;
    return this.backend.target_draw(
      id,
      canvas.width,
      canvas.height,
      new Uint32Array(0),
      new Float32Array([color.r, color.g, color.b, 1]),
    );
  }
  #mesh(mesh, p) {
    const g = mesh.geometry,
      record = this.#record(g);
    const cache = (record[p.attrKey] ??= { id: this.#id(record) });
    let changed = !cache.versions;
    if (!changed) {
      for (let i = 0; i < p.names.length; i++) {
        const a = g.getAttribute(p.names[i]);
        if (cache.versions[i] !== a?.version || cache.refs[i] !== a) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      const count = g.attributes.position.count;
      const attrs = p.names.map((name) => g.getAttribute(name));
      let packed =
        this.backend.target_attributes && Number.isInteger(count) && count > 0 && count <= 1048576;
      for (let i = 0; i < attrs.length; i++) {
        const a = attrs[i];
        if (!a) continue;
        requireValue(
          !a.isInterleavedBufferAttribute && a.itemSize === p.widths[i],
          'unsupported attribute layout',
        );
        if (
          !(a.array instanceof Float32Array) ||
          a.normalized ||
          !Number.isInteger(a.count) ||
          a.count * a.itemSize !== a.array.length ||
          a.getComponent !== BufferAttribute.prototype.getComponent
        )
          packed = false;
      }
      if (packed) {
        // Rust reads the original views, interleaves the GPU layout and
        // zero-fills missing/short attributes with no JS per-vertex calls.
        const columns = attrs.map((a) => (a ? bytes(a.array) : empty));
        this.backend.target_attributes(cache.id, count, p.widths, columns);
        for (const column of columns) this.counters.geometryBytes += column.byteLength;
      } else {
        const values = new Float32Array(count * p.stride);
        let offset = 0;
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i],
            size = p.widths[i];
          if (a) {
            for (let j = 0; j < Math.min(count, a.count); j++)
              for (let k = 0; k < size; k++)
                values[j * p.stride + offset + k] = a.getComponent(j, k);
          }
          offset += size;
        }
        this.backend.target_buffer(cache.id, bytes(values));
        this.counters.geometryBytes += values.byteLength;
      }
      cache.refs = attrs;
      cache.versions = attrs.map((a) => a?.version);
      this.counters.geometryUploads++;
      this.counters.transferCalls++;
    }
    if (g.index && (record.index !== g.index || record.version !== g.index.version)) {
      record.ix ??= this.#id(record);
      const indices = Uint32Array.from(g.index.array);
      this.backend.target_buffer(record.ix, bytes(indices));
      record.index = g.index;
      record.version = g.index.version;
      this.counters.geometryBytes += indices.byteLength;
      this.counters.transferCalls++;
    }
    let instances = this.identity;
    if (mesh.isInstancedMesh) {
      const inst = this.#record(mesh),
        a = mesh.instanceMatrix;
      instances = inst.matrix ??= this.#id(inst);
      if (inst.source !== a || inst.version !== a.version) {
        this.backend.target_buffer(instances, bytes(a.array));
        this.counters.instanceBytes += a.array.byteLength;
        this.counters.transferCalls++;
        inst.source = a;
        inst.version = a.version;
      }
    }
    return [cache.id, g.index ? record.ix : 0, instances];
  }
  #program(m, shader, target, id) {
    const flags =
      m.side |
      (target?.depthBuffer ? 4 : 0) |
      (m.depthWrite ? 8 : 0) |
      (m.depthTest ? 16 : 0) |
      (m.transparent ? 32 : 0);
    // Avoid hashing long GLSL source on every draw. Material edits follow
    // three.js needsUpdate semantics. Rebind changed textures every pass.
    let programs = this.#materialPrograms.get(m);
    if (!programs) {
      programs = new Map();
      this.#materialPrograms.set(m, programs);
    }
    const variant = [flags, target?.texture.type, target?.texture.colorSpace].join('/');
    const cached = programs.get(variant);
    const flipped = (k) => {
      const t = shader.uniforms[k]?.value;
      return !!(t?.isRenderTargetTexture || t?.flipY);
    };
    if (
      cached &&
      cached.version === m.version &&
      cached.map === !!m.map &&
      cached.vertex === shader.vertexShader &&
      cached.fragment === shader.fragmentShader &&
      cached.p.samplers.every((name, i) => cached.flips[i] === flipped(name))
    )
      return cached.p;
    const key = JSON.stringify([
      variant,
      shader.defines,
      shader.vertexShader,
      shader.fragmentShader,
      Object.keys(shader.uniforms)
        .filter((k) => flipped(k))
        .sort(),
    ]);
    let p = this.#programs.get(key);
    if (!p) {
      p = translate(shader);
      p.attrKey = JSON.stringify([...p.attrs]);
      p.names = [...p.attrs.keys()];
      p.widths = [...p.attrs.values()];
      p.stride = p.widths.reduce((n, w) => n + w, 0);
      p.id = ++this.#next;
      this.backend.target_program(
        p.vertex,
        p.fragment,
        new Uint32Array([p.id, id, flags, p.samplers.length, ...p.attrs.values()]),
      );
      this.#programs.set(key, p);
      this.counters.transferCalls++;
    }
    programs.set(variant, {
      p,
      version: m.version,
      map: !!m.map,
      vertex: shader.vertexShader,
      fragment: shader.fragmentShader,
      flips: p.samplers.map(flipped),
    });
    return p;
  }
  draw(target, scene, camera, canvas, clear, info) {
    const backend = this.backend;
    const c = (this.counters = {
      worldBatches: 0,
      worldInstances: 0,
      worldSkipped: 0,
      worldBytes: 0,
      nativePoints: 0,
      nativePointBytes: 0,
      nativeQuadBytes: 0,
      passDraws: 0,
      passEdits: 0,
      passBytes: 0,
      passExpandedBytes: 0,
      matrixMs: null,
      batchMs: null,
      syncMs: null,
      submitMs: null,
      renderWorldTests: 0,
      renderWorldEdits: 0,
      renderWorldTransforms: 0,
      renderWorldFallbacks: 0,
      imageUploadBytes: 0,
      nativeCullTests: 0,
      nativeCulled: 0,
      nativeCullBytes: 0,
      canvasUploadBytes: 0,
      gpuShaderBatches: 0,
      gpuShaderUpdates: 0,
      packedBatches: 0,
      packedVertices: 0,
      gpuSkins: 0,
      nativeBones: 0,
      nativePoseBytes: 0,
      poseUpdates: 0,
      poseBytes: 0,
      indexUpdates: 0,
      indexBytes: 0,
      nodesVisited: 0,
      extractionPasses: 0,
      extractionReuses: 0,
      extractionCandidates: 0,
      extractionEdits: 0,
      extractionBytes: 0,
      materialVariants: 0,
      materialReused: 0,
      materialEdits: 0,
      materialBytes: 0,
      transferCalls: 1,
      transferBytes: 0,
      geometryBytes: 0,
      textureBytes: 0,
      instanceBytes: 0,
      geometryUploads: 0,
      textureUploads: 0,
      textureReuses: 0,
      culled: 0,
      verticesSaved: 0,
      bakedShaders: 0,
      shaderUpdates: 0,
      customHooks: 0,
      independentEmissiveMaps: 0,
      vertexAO: 0,
      instances: 0,
      visibilityDispatches: 0,
      path: 'ShaderPass',
      adapter: backend.adapter(),
    });
    if (target) validateTarget(target);
    const id = target ? this.#image(target.texture, target) : 0;
    const bg = scene.background ?? clear;
    requireValue(bg?.isColor, 'expected solid clear color');
    // Pass buffers are consumed synchronously by both host backends.
    // Reuse a typed uniform arena, including zeroed alignment padding.
    let data = this.#uniforms,
      used = 4;
    data[0] = bg.r;
    data[1] = bg.g;
    data[2] = bg.b;
    data[3] = 1;
    const commands = [],
      objects = [];
    const clock = globalThis.__native?.clock ?? (() => globalThis.performance?.now());
    const start = clock();
    Object.assign(c, this.#tree.update(backend, scene));
    c.transferCalls += c.matrixCalls;
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    c.matrixMs = start == null ? null : clock() - start;
    const tree = c.matrixNativeScan ? this.#tree.nativeTree(scene) : null;
    const candidates = tree?.cull ? [] : null;
    eye.setFromMatrixPosition(camera.matrixWorld);
    this.#frustum.setFromProjectionMatrix(
      this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    this.#tree.visit(scene, c, (o) => {
      if (!o.layers.test(camera.layers)) return;
      requireValue(!o.isLine && !o.isPoints && !o.isSprite, 'expected triangle meshes');
      if (!o.isMesh || (o.isInstancedMesh && !o.count)) return;
      const m = scene.overrideMaterial ?? o.material;
      requireValue(
        m && (m.isShaderMaterial || m.isMeshBasicMaterial),
        'unsupported target material ' + m?.type,
      );
      if (!m.visible) return;
      if (candidates) candidates.push(o);
      else if (o.frustumCulled && !this.#frustum.intersectsObject(o)) {
        c.culled++;
        return;
      }
      objects.push({ o, m });
    });
    if (candidates) {
      const mask = this.#visibility.test(backend, candidates, this.#frustum, null, c, tree, id);
      let kept = 0;
      for (let i = 0; i < objects.length; i++) {
        const o = candidates[i],
          state = mask?.[i];
        if (state === 2) {
          c.nativeCulled++;
          c.culled++;
        } else if (!state && o.frustumCulled && !this.#frustum.intersectsObject(o)) {
          c.culled++;
        } else objects[kept++] = objects[i];
      }
      objects.length = kept;
    }
    objects.sort(
      (a, b) =>
        Number(a.m.transparent) - Number(b.m.transparent) || a.o.renderOrder - b.o.renderOrder,
    );
    const sorted = clock();
    c.batchMs = start == null ? null : sorted - start - c.matrixMs;
    // The fallback still sends the original aligned stream. Native passes
    // share a camera header and keep a draw table per target, including
    // the screen. Always capture user uniforms anew, even if version is
    // unchanged: arrays, colors and getter-backed values are live.
    const stream = backend.target_draw_compact
      ? target
        ? this.#record(target)
        : this.#screen
      : null;
    const previous = stream?.draws;
    const next = stream ? [] : null;
    let expanded = 4,
      commandWords = 0;
    if (stream) {
      data.set(camera.matrixWorldInverse.elements, 4);
      data.set(camera.projectionMatrix.elements, 20);
      eye.toArray(data, 36);
      data[39] = 0;
      used = 40;
    }
    let triangles = 0,
      calls = 0;
    for (const { o, m } of objects) {
      const g = o.geometry,
        n = o.isInstancedMesh ? o.count : 1,
        start = g.drawRange.start;
      const count = Math.min(g.drawRange.count, (g.index ?? g.attributes.position).count - start);
      if (count <= 0) continue;
      const shader = m.isShaderMaterial ? m : basic(m, o.isInstancedMesh, !target);
      const p = this.#program(m, shader, target, id);
      const handles = this.#mesh(o, p);
      const size = p.slots * 4;
      expanded = Math.ceil(expanded / 64) * 64 + size;
      commandWords += 9 + p.samplers.length;
      const offset = stream ? used : Math.ceil(used / 64) * 64;
      const end = offset + size - (stream ? 43 : 0);
      if (end > data.length) {
        const grown = new Float32Array(Math.max(end, data.length * 2));
        grown.set(data.subarray(0, used));
        this.#uniforms = data = grown;
      }
      data.fill(0, stream ? offset + 41 : used, end);
      used = end;
      o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
      o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
      data.set(o.matrixWorld.elements, offset);
      if (stream) {
        data.set(o.modelViewMatrix.elements, offset + 16);
        data.set(o.normalMatrix.elements, offset + 32);
      } else {
        data.set(camera.matrixWorldInverse.elements, offset + 16);
        data.set(camera.projectionMatrix.elements, offset + 32);
        data.set(o.modelViewMatrix.elements, offset + 48);
        for (let i = 0; i < 9; i++)
          data[offset + 64 + i + Math.floor(i / 3)] = o.normalMatrix.elements[i];
        eye.toArray(data, offset + 80);
      }
      if (p.uniforms.size) {
        const array = data.subarray(offset + (stream ? 41 : 0), end);
        const base = stream ? 21 : 0;
        for (const [key, { slot, n, array: isArray }] of p.uniforms) {
          const value = shader.uniforms[key]?.value;
          for (let i = 0; i < n; i++) {
            const v = isArray ? value?.[i] : value;
            if (v?.toArray) v.toArray(array, (slot - base + i) * 4);
            else if (typeof v === 'number') array[(slot - base + i) * 4] = v;
          }
        }
      }
      const old = previous?.[calls];
      let dirty =
        !old ||
        old[0] !== p.id ||
        old[1] !== handles[0] ||
        old[2] !== handles[1] ||
        old[3] !== handles[2] ||
        old[4] !== start ||
        old[5] !== count ||
        old[6] !== n;
      const keys = [];
      for (const key of p.samplers) {
        const texture = shader.uniforms[key]?.value ?? noMap;
        requireValue(texture !== target?.texture, 'Render target feedback loop');
        const handle = this.#image(texture);
        if (!dirty && old[9 + keys.length] !== handle) dirty = true;
        keys.push(handle);
      }
      if (!stream) commands.push(p.id, ...handles, start, count, n, offset, size, ...keys);
      else if (dirty) {
        const row = [p.id, ...handles, start, count, n, size - 84, keys.length, ...keys];
        commands.push(calls, ...row);
        next.push(row);
        c.passEdits++;
      } else next.push(old);
      c.instances += n;
      triangles += (count * n) / 3;
      calls++;
    }
    const words = Uint32Array.from(commands);
    const synced = clock();
    c.syncMs = start == null ? null : synced - sorted;
    if (stream) {
      // An exception or rejected submission invalidates the producer's
      // snapshot. The next pass resends every row.
      stream.draws = null;
      if (!backend.target_draw_compact(id, calls, words, data.subarray(0, used))) return;
      stream.draws = next;
    } else if (!backend.target_draw(id, canvas.width, canvas.height, words, data.subarray(0, used)))
      return;
    c.passDraws = calls;
    c.submitMs = start == null ? null : clock() - synced;
    c.materialSlots = this.#programs.size;
    c.passBytes = 4 * (commands.length + used);
    c.passExpandedBytes = 4 * (commandWords + expanded);
    c.transferBytes =
      c.extractionBytes +
      c.nativeCullBytes +
      c.matrixBytes +
      c.geometryBytes +
      c.textureBytes +
      c.instanceBytes +
      c.passBytes;
    info.render.frame++;
    info.render.calls = calls;
    info.render.triangles = triangles;
    info.tide = c;
  }
}
