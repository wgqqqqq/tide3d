// The render-target path supports MeshBasicMaterial and a subset of GLSL ES
// ShaderMaterial. Naga validates both stages. Keep geometry, texture and
// program handles persistent, with one command stream per render() pass.
import { instanceSource } from './instances.js';
import { Visibility } from './visibility.js';
import { TransformSync } from './tree.js';
import {
  AdditiveBlending,
  BufferAttribute,
  RGBAFormat,
  Frustum,
  HalfFloatType,
  LessEqualDepth,
  NeverDepth,
  NotEqualDepth,
  Material,
  Matrix4,
  NearestFilter,
  LinearFilter,
  LinearMipmapNearestFilter,
  NearestMipmapNearestFilter,
  LinearMipmapLinearFilter,
  NearestMipmapLinearFilter,
  ClampToEdgeWrapping,
  LinearSRGBColorSpace,
  NoColorSpace,
  NoBlending,
  NormalBlending,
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
      !t.depthTexture &&
      !t.stencilBuffer &&
      t.texture.format === RGBAFormat &&
      [HalfFloatType, UnsignedByteType].includes(t.texture.type) &&
      !t.scissorTest,
    'expected default render target or one 2D RGBA target without depthTexture, stencil or scissor',
  );
  requireValue(
    t.samples === 0 || t.samples === 1 || t.samples === 4,
    'expected samples = 0, 1 or 4',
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
// The scene pipeline submits bound instances even with a basic material.
// A ShaderMaterial-only composition chain retains its own GLSL pass path.
export function requiresScenePass(scene) {
  let found = false;
  scene.traverseVisible((o) => {
    const m = scene.overrideMaterial ?? o.material;
    if (!m?.visible) return;
    if (
      o.isPoints ||
      o.isLine ||
      (o.isMesh && (o[instanceSource] || (!m.isShaderMaterial && !m.isMeshBasicMaterial)))
    )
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
function basic(m, instanced, screen, colored) {
  // The linear output of an sRGB UI texture must be encoded once when
  // composing directly to the display. Intermediate targets stay linear.
  const encode = screen && (m.map?.isRenderTargetTexture ||
    (m.toneMapped === false && m.map?.colorSpace === SRGBColorSpace));
  return {
    uniforms: { tint: { value: m.color }, opacity: { value: m.opacity }, map: { value: m.map } },
    vertexShader:
      (colored ? 'varying vec3 vInstance;' : '') +
      'varying vec2 vUv; void main(){vUv=uv;' +
      (colored ? 'vInstance=instanceColor;' : '') +
      'gl_Position=projectionMatrix*modelViewMatrix*' +
      (instanced ? 'instanceMatrix*' : '') +
      'vec4(position,1.0);}',
    fragmentShader:
      (colored ? 'varying vec3 vInstance;' : '') +
      'varying vec2 vUv;uniform vec3 tint;uniform float opacity;' +
      (m.map ? 'uniform sampler2D map;' : '') +
      'void main(){vec4 pixel=vec4(tint,opacity)' +
      (colored ? '*vec4(vInstance,1.0)' : '') +
      (m.map ? '*texture2D(map,vUv)' : '') +
      (encode
        ? ';vec3 c=max(pixel.rgb,vec3(0.0));vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;' +
          'pixel.rgb=mix(c*12.92,high,step(vec3(0.0031308),c))'
        : '') +
      (m.premultipliedAlpha ? ';pixel.rgb*=pixel.a' : '') +
      ';gl_FragColor=pixel;}',
  };
}
const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
const swizzle = { float: '.x', vec2: '.xy', vec3: '.xyz', vec4: '' };
const declaration =
  /\buniform\s+(\w+)\s+((?:\w+\s*(?:\[\s*\d+\s*\])?\s*,\s*)*\w+\s*(?:\[\s*\d+\s*\])?)\s*;/g;
// Resolve simple material guards before reflecting attributes and uniforms.
// A declaration inside an inactive branch must never require a vertex buffer.
// Leave source-defined macros and general expressions to Naga's preprocessor.
function guardedInputs(source, defines, builtins) {
  if (
    !/^\s*#\s*ifn?def\b/m.test(source) ||
    /^\s*#\s*(?:define|undef|if|elif|include)\b/m.test(source)
  )
    return source;
  const stack = [];
  let enabled = true;
  const result = source.split('\n').map((line) => {
    const guard = line.match(/^\s*#\s*(ifdef|ifndef)\s+(\w+)\s*$/);
    if (guard) {
      const name = guard[2];
      const set =
        builtins.includes(name) || (Object.hasOwn(defines, name) && defines[name] !== false);
      stack.push({ parent: enabled, seenElse: false });
      enabled = enabled && (guard[1] === 'ifdef' ? set : !set);
    } else if (/^\s*#\s*else\s*$/.test(line)) {
      const last = stack.at(-1);
      requireValue(last && !last.seenElse, 'unexpected shader #else');
      last.seenElse = true;
      enabled = last.parent && !enabled;
    } else if (/^\s*#\s*endif\s*$/.test(line)) {
      requireValue(stack.length, 'unexpected shader #endif');
      enabled = stack.pop().parent;
    } else return enabled ? line : '';
    return '';
  });
  requireValue(!stack.length, 'unclosed shader conditional');
  return result.join('\n');
}
// A manual DataTexture chain includes level zero. Keep the ordinary default
// Texture path separate; no implicit CPU generation or per-frame repacking.
const usesLevels = (t) =>
  !!t?.mipmaps?.length && t.minFilter !== NearestFilter && t.minFilter !== LinearFilter;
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
  requireValue(
    supported,
    'manual mipmaps require RGBA8 DataTexture UV0, linear or sRGB, clamp or repeat, anisotropy 1',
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
  requireValue(
    Number.isSafeInteger(width) &&
      Number.isSafeInteger(height) &&
      Math.min(width, height) > 0 &&
      t.mipmaps.length === Math.floor(Math.log2(Math.max(width, height))) + 1,
    'supply the complete mipmaps chain from level 0 through 1x1',
  );
  let bytes = 0;
  for (const [i, level] of t.mipmaps.entries()) {
    const w = Math.max(1, Math.floor(width / 2 ** i)),
      h = Math.max(1, Math.floor(height / 2 ** i));
    requireValue(
      level?.width === w &&
        level?.height === h &&
        level?.data instanceof Uint8Array &&
        level.data.length === w * h * 4,
      'mipmaps[' + i + '] must be a packed ' + w + 'x' + h + ' RGBA8 level',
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
function translate(m, instanced, colored, screen) {
  const clean = (s) =>
    s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/precision\s+\w+\s+float\s*;/g, '');
  const defines = m.defines ?? {};
  let vs = guardedInputs(clean(m.vertexShader), defines, [
      instanced && 'USE_INSTANCING',
      colored && 'USE_INSTANCING_COLOR',
    ]),
    fs = guardedInputs(clean(m.fragmentShader), defines, [
      m.premultipliedAlpha && 'PREMULTIPLIED_ALPHA',
    ]);
  // three.js writes linear RGB to intermediate targets. Encode once on
  // presentation, using the same piecewise transfer as MeshBasicMaterial.
  fs = fs.replace(/^[ \t]*#include\s*<colorspace_fragment>/gm, screen
    ? '{vec3 c=max(gl_FragColor.rgb,vec3(0.0));vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;' +
      'gl_FragColor.rgb=mix(c*12.92,high,step(vec3(0.0031308),c));}'
    : '');
  const attrs = new Map([
      ['position', 3],
      ['normal', 3],
      ['uv', 2],
    ]),
    varying = new Map(),
    uniforms = new Map(),
    samplers = [];
  // WebGL uses lower-left fragment coordinates. WebGPU uses a top-left
  // viewport. The camera block's spare word follows the active attachment.
  vs = vs
    .replace(/\bgl_InstanceID\b/g, 'gl_InstanceIndex')
    .replace(/\bgl_VertexID\b/g, 'gl_VertexIndex');
  fs = fs.replace(
    /\bgl_FragCoord\b/g,
    'vec4(gl_FragCoord.x,tideU[20].w-gl_FragCoord.y,gl_FragCoord.zw)',
  );
  let header = '#version 450\n';
  if (/\bdFdy\s*\(/.test(fs)) {
    for (const type of ['float', 'vec2', 'vec3', 'vec4'])
      header += type + ' tideDdy(' + type + ' v){return -dFdy(v);}\n';
    fs = fs.replace(/\bdFdy\s*\(/g, 'tideDdy(');
  }
  if (colored) attrs.set('instanceColor', 3);
  for (const [k, v] of Object.entries(m.defines ?? {}))
    if (v !== false) header += '#define ' + k + ' ' + v + '\n';
  function vary(source, io) {
    return source.replace(/\bvarying\s+(\w+)\s+(\w+)\s*;/g, (_, type, name) => {
      if (!varying.has(name)) varying.set(name, varying.size);
      return 'layout(location=' + varying.get(name) + ') ' + io + ' ' + type + ' ' + name + ';';
    });
  }
  vs = vary(vs, 'out').replace(/\battribute\s+(\w+)\s+(\w+)\s*;/g, (_, type, name) => {
    requireValue(Object.hasOwn(widths, type) && !attrs.has(name), 'unsupported attribute ' + name);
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
  const extract = (_, type, names) => {
    for (const token of names.split(',')) {
      const [, name, dim] = token.trim().match(/^(\w+)\s*(?:\[\s*(\d+)\s*\])?$/);
      const n = dim ? Number(dim) : 1;
      if (type === 'sampler2D') {
        requireValue(!dim && !uniforms.has(name), 'unsupported sampler ' + name);
        if (!samplers.includes(name)) samplers.push(name);
      } else if (uniforms.has(name)) {
        const other = uniforms.get(name);
        requireValue(
          other.type === type && other.n === n && other.array === !!dim,
          'conflicting uniform ' + name,
        );
      } else {
        requireValue(
          (type === 'mat4' || Object.hasOwn(widths, type)) &&
            !samplers.includes(name) &&
            n >= 1 &&
            n <= 256,
          'unsupported uniform ' + name,
        );
        uniforms.set(name, { type, n, slot: slots, array: !!dim });
        slots += n * (type === 'mat4' ? 4 : 1);
      }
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
  if ([...uniforms.values()].some((u) => u.type === 'mat4'))
    header += 'mat4 tideMat4(int i){return mat4(tideU[i],tideU[i+1],tideU[i+2],tideU[i+3]);}\n';
  for (const [key, { slot, type, array }] of uniforms) {
    if (array) {
      const sub = (source) =>
        source.replace(
          new RegExp('\\b' + key + '\\s*\\[([^\\]]+)\\]', 'g'),
          type === 'mat4'
            ? 'tideMat4(' + slot + '+4*int($1))'
            : 'tideU[' + slot + '+($1)]' + swizzle[type],
        );
      vs = sub(vs);
      fs = sub(fs);
    } else if (type === 'mat4') header += '#define ' + key + ' tideMat4(' + slot + ')\n';
    else header += '#define ' + key + ' tideU[' + slot + ']' + swizzle[type] + '\n';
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
    const levels = usesLevels(t);
    const implicitLod = levels || !!(mipFlags(t, true) & 2048);
    const sampler = 'sampler2D(tideT' + i + ',tideS' + i + ')';
    // Only fragment texture() may derive its LOD from the pixel footprint.
    // Vertex texture2D without an explicit level still means level zero.
    header +=
      'vec4 tideRead' + i + '(vec2 tc){return textureLod(' + sampler + ',' + texcoord + ',0.0);}\n';
    if (implicitLod)
      fs =
        'vec4 tideImplicit' +
        i +
        '(vec2 tc){return texture(' +
        sampler +
        ',' +
        texcoord +
        ');}\n' +
        fs;
    const lodCall = new RegExp(
      '\\b(?:textureLod|texture2DLodEXT)\\s*\\(\\s*' + name + '\\s*,',
      'g',
    );
    if (vs.match(lodCall) || fs.match(lodCall)) {
      requireValue(
        levels,
        name +
          ': explicit textureLod needs a complete manual mipmaps chain. Use texture2D for single-level input.',
      );
      header +=
        'vec4 tideLod' +
        i +
        '(vec2 tc,float level){return textureLod(' +
        sampler +
        ',' +
        texcoord +
        ',level);}\n';
      vs = vs.replace(lodCall, 'tideLod' + i + '(');
      fs = fs.replace(lodCall, 'tideLod' + i + '(');
    }
    const implicit = new RegExp('\\btexture(?:2D)?\\s*\\(\\s*' + name + '\\s*,', 'g');
    vs = vs.replace(implicit, 'tideRead' + i + '(');
    fs = fs.replace(implicit, (implicitLod ? 'tideImplicit' : 'tideRead') + i + '(');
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
    (instanced && !m.defines?.USE_INSTANCING ? '#define USE_INSTANCING 1\n' : '') +
    (colored && !m.defines?.USE_INSTANCING_COLOR ? '#define USE_INSTANCING_COLOR 1\n' : '') +
    attrDecl +
    '\n' +
    instances +
    '\n#define instanceMatrix mat4(tideI0,tideI1,tideI2,tideI3)\n' +
    vs.replace(/\bvoid\s+main\s*\(/, 'void tideMain(') +
    '\nvoid main(){ tideMain(); gl_Position.z=(gl_Position.z+gl_Position.w)*0.5; }';
  const fragment =
    header +
    (m.premultipliedAlpha && !m.defines?.PREMULTIPLIED_ALPHA
      ? '#define PREMULTIPLIED_ALPHA 1\n'
      : '') +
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
  #layers = null;
  resetScreen() {
    this.#layers = null;
  }
  #cache = new WeakMap();
  #dispose = new Set();
  #mixed = false;
  #programs = new Map();
  #frustum = new Frustum();
  #clip = new Matrix4();
  constructor(backend) {
    this.backend = backend;
    requireValue(backend.target_draw, 'this host does not expose target passes');
    this.identity = ++this.#next;
    backend.target_buffer(this.identity, bytes(identity));
  }
  dispose() {
    if (!this.identity) return;
    for (const fn of this.#dispose) fn();
    this.backend.target_release(this.identity);
    this.identity = 0;
    this.#layers = null;
  }
  #record(owner) {
    let entry = this.#cache.get(owner);
    if (!entry) {
      entry = { handles: [] };
      this.#cache.set(owner, entry);
      const release = () => {
        if (this.#cache.get(owner) !== entry) return;
        owner.removeEventListener?.('dispose', release);
        this.#dispose.delete(release);
        this.#cache.delete(owner);
        for (const id of entry.handles) this.backend.target_release(id);
        if (entry.programs)
          for (const { p } of entry.programs.values()) this.#releaseProgram(p);
      };
      if (owner._listeners || Object.isExtensible(owner)) owner.addEventListener?.('dispose', release);
      this.#dispose.add(release);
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
    const { width, height } = t.image;
    const levels = mipFlags(t, !target);
    const flags =
      levels ||
      (target ? 1 : 0) |
        (t.type === HalfFloatType ? 2 : 0) |
        (target?.depthBuffer ? 4 : 0) |
        (t.magFilter === NearestFilter ? 8 : 0) |
        (t.wrapS === RepeatWrapping ? 16 : 0) |
        (t.colorSpace === SRGBColorSpace ? 32 : 0) |
        (target?.samples === 4 ? 64 : 0);
    // Changing samples or depthBuffer need not bump the texture version.
    if (
      record.id &&
      record.version === t.version &&
      record.texture === t &&
      record.flags === flags &&
      record.width === width &&
      record.height === height
    )
      return record.id;
    const id = record.id ?? this.#id(record);
    const data = target ? empty : levels & 128 ? packMips(t) : pixels(t);
    this.backend.target_image(id, width, height, flags, data);
    Object.assign(record, { id, version: t.version, texture: t, flags, width, height });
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
    if (!target) this.resetScreen();
    const id = target ? this.attachment(target) : 0;
    return this.backend.target_draw(
      id,
      canvas.width,
      canvas.height,
      new Uint32Array(0),
      new Float32Array([color.r, color.g, color.b, 1]),
    );
  }
  #instances(mesh, p, count) {
    const matrix = mesh.instanceMatrix;
    const owner = mesh.isInstancedMesh ? mesh : mesh.geometry;
    const cache = this.#record(owner);
    const records = (cache.instances ??= new Map());
    let stream = records.get(p.instanceKey);
    if (!stream) {
      stream = { id: this.#id(cache), refs: [], versions: [], divisors: [] };
      records.set(p.instanceKey, stream);
    }
    requireValue(
      Number.isInteger(count) &&
        count > 0 &&
        count <= 0xffffffff &&
        (!matrix ||
          (matrix.array instanceof Float32Array &&
            matrix.itemSize === 16 &&
            count <= matrix.count &&
            matrix.meshPerAttribute === 1)),
      'invalid instance matrix or count',
    );
    const attrs = p.instanceNames.map((name) =>
      name === 'instanceColor' && mesh.instanceColor
        ? mesh.instanceColor
        : mesh.geometry.getAttribute(name),
    );
    let dirty =
      stream.source !== matrix || stream.version !== matrix?.version || count > (stream.rows ?? 0);
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i];
      requireValue(
        a?.isInstancedBufferAttribute &&
          !a.isInterleavedBufferAttribute &&
          a.itemSize === p.instanceWidths[i] &&
          Number.isInteger(a.meshPerAttribute) &&
          a.meshPerAttribute > 0 &&
          Number.isInteger(a.count) &&
          a.count >= Math.ceil(count / a.meshPerAttribute),
        'invalid or short instance attribute ' + p.instanceNames[i],
      );
      if (
        stream.refs[i] !== a ||
        stream.versions[i] !== a.version ||
        stream.divisors[i] !== a.meshPerAttribute
      )
        dirty = true;
    }
    if (dirty) {
      let values = matrix?.array;
      if (attrs.length || !matrix) {
        const stride = p.instanceStride;
        requireValue(count * stride <= 67108864, 'instance buffer exceeds 256 MiB');
        values = new Float32Array(count * stride);
        for (let row = 0; row < count; row++) {
          const dst = row * stride;
          if (matrix) {
            for (let j = 0; j < 16; j++) values[dst + j] = matrix.array[row * 16 + j];
          } else values.set(identity, dst);
          let start = dst + 16;
          for (const a of attrs) {
            const source = Math.floor(row / a.meshPerAttribute);
            for (let k = 0; k < a.itemSize; k++) values[start++] = a.getComponent(source, k);
          }
        }
      }
      this.backend.target_buffer(stream.id, bytes(values));
      this.counters.instanceBytes += values.byteLength;
      this.counters.transferCalls++;
      stream.source = matrix;
      stream.version = matrix?.version;
      stream.rows = values.length / p.instanceStride;
      stream.refs = attrs;
      stream.versions = attrs.map((a) => a.version);
      stream.divisors = attrs.map((a) => a.meshPerAttribute);
    }
    return stream.id;
  }
  #mesh(mesh, p, n) {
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
        if (i >= 3)
          requireValue(a && a.count >= count, 'missing or short vertex attribute ' + p.names[i]);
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
    const instances =
      mesh.isInstancedMesh || g.isInstancedBufferGeometry
        ? this.#instances(mesh, p, n)
        : this.identity;
    return [cache.id, g.index ? record.ix : 0, instances];
  }
  #releaseProgram(p) {
    if (--p.refs) return;
    this.#programs.delete(p.key);
    this.backend.target_release(p.id);
  }

  #program(m, shader, target, id, mesh) {
    requireValue(
      m.blending === NormalBlending || m.blending === AdditiveBlending || m.blending === NoBlending,
      'unsupported material blending ' + m.blending,
    );
    if (m.isMeshBasicMaterial) {
      requireValue(
        !m.envMap || m.reflectivity === 0,
        'per-material envMap is not sampled. Use scene.environment on a standard material.',
      );
      requireValue(
        !m.aoMap || m.aoMapIntensity === 0,
        'aoMap is not sampled on a basic target. Bake AO into the color map.',
      );
    }
    // Bits 11–13 encode the three.js comparison. Zero retains LessEqual
    // for older command streams. Include the comparison in both cache keys.
    const comparison = m.depthTest ? m.depthFunc : LessEqualDepth;
    requireValue(
      Number.isInteger(comparison) && comparison >= NeverDepth && comparison <= NotEqualDepth,
      'invalid depthFunc ' + comparison + ' (use a three.js depth constant)',
    );
    const flags =
      ((comparison ^ LessEqualDepth) << 11) |
      m.side |
      (!target || target.depthBuffer ? 4 : 0) |
      (m.depthWrite && m.depthTest ? 8 : 0) |
      (m.depthTest ? 16 : 0) |
      (m.transparent && m.blending === NormalBlending ? 32 : 0) |
      (m.blending === AdditiveBlending ? 256 : 0) |
      (m.colorWrite === false ? 512 : 0) |
      (m.premultipliedAlpha ? 1024 : 0) |
      (this.#mixed ? 128 : 0);
    // Avoid hashing long GLSL source on every draw. Material edits follow
    // three.js needsUpdate semantics. Rebind changed textures every pass.
    const programs = (this.#record(m).programs ??= new Map());
    const instanced = !!mesh.isInstancedMesh;
    const colored = instanced && !!mesh.instanceColor;
    const columns = Object.keys(mesh.geometry.attributes).filter(
      (name) => mesh.geometry.attributes[name].isInstancedBufferAttribute,
    );
    if (colored) columns.push('instanceColor');
    const instanceLayout = JSON.stringify([instanced, colored, columns.sort()]);
    const variant = [
      flags,
      instanceLayout,
      target?.texture.type,
      target?.texture.colorSpace,
      target?.samples,
    ].join('/');
    const cached = programs.get(variant);
    const sampling = (k) => {
      const t = shader.uniforms[k]?.value;
      return Number(!!(t?.isRenderTargetTexture || t?.flipY)) | (mipFlags(t, true) & (128 | 2048));
    };
    if (
      cached &&
      cached.version === m.version &&
      cached.map === !!m.map &&
      cached.vertex === shader.vertexShader &&
      cached.fragment === shader.fragmentShader &&
      cached.p.samplers.every((name, i) => cached.sampling[i] === sampling(name))
    )
      return cached.p;
    const key = JSON.stringify([
      variant,
      shader.defines,
      shader.vertexShader,
      shader.fragmentShader,
      Object.keys(shader.uniforms)
        .filter((k) => sampling(k))
        .map((k) => k + ':' + sampling(k))
        .sort(),
    ]);
    let p = this.#programs.get(key);
    if (!p) {
      p = translate(shader, instanced, colored, !target);
      const vertices = [],
        instances = [],
        layout = [];
      for (const [name, width] of p.attrs) {
        const perInstance = columns.includes(name);
        if (perInstance)
          requireValue(
            instanced || mesh.geometry.isInstancedBufferGeometry,
            'instance attribute requires instancing: ' + name,
          );
        (perInstance ? instances : vertices).push([name, width]);
        layout.push(width | (perInstance ? 0x100 : 0));
      }
      p.attrKey = JSON.stringify(vertices);
      p.names = vertices.map(([name]) => name);
      p.widths = vertices.map(([, width]) => width);
      p.stride = p.widths.reduce((n, w) => n + w, 0);
      p.instanceKey = JSON.stringify(instances);
      p.instanceNames = instances.map(([name]) => name);
      p.instanceWidths = instances.map(([, width]) => width);
      p.instanceStride = p.instanceWidths.reduce((n, w) => n + w, 16);
      p.id = ++this.#next;
      this.backend.target_program(
        p.vertex,
        p.fragment,
        new Uint32Array([p.id, id, flags, p.samplers.length, ...layout]),
      );
      p.key = key;
      p.refs = 0;
      this.#programs.set(key, p);
      this.counters.transferCalls++;
    }
    if (cached?.p !== p) {
      p.refs++;
      if (cached) this.#releaseProgram(cached.p);
    }
    programs.set(variant, {
      p,
      version: m.version,
      map: !!m.map,
      vertex: shader.vertexShader,
      fragment: shader.fragmentShader,
      sampling: p.samplers.map(sampling),
    });
    return p;
  }
  draw(target, scene, camera, canvas, clear, info, mixedObjects = null, preserve = false) {
    this.#mixed = !!mixedObjects;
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
      fragmentAO: 0,
      vertexAO: 0,
      instances: 0,
      visibilityDispatches: 0,
      path: 'ShaderPass',
      adapter: backend.adapter(),
    });
    if (target) validateTarget(target);
    const id = target ? this.#image(target.texture, target) : 0;
    const bg = mixedObjects ? clear : (scene.background ?? clear);
    requireValue(bg?.isColor, 'expected solid clear color');
    // Pass buffers are consumed synchronously by both host backends.
    // Reuse a typed uniform arena, including zeroed alignment padding.
    let data = this.#uniforms,
      used = 4;
    data[0] = bg.r;
    data[1] = bg.g;
    data[2] = bg.b;
    data[3] = 1;
    // A native SurfaceTexture is presented once. For explicit autoClear=false
    // replay prior canvas commands with frozen uniforms before the next layer.
    // Offscreen draws keep their normal independent attachment lifetime.
    const prior = preserve && this.#layers;
    if (!target && !mixedObjects) this.resetScreen();
    if (prior) {
      requireValue(prior.width === canvas.width && prior.height === canvas.height,
        'clear the screen after resizing');
      requireValue(prior.count < 64, 'clear the screen before composing more than 64 layers');
      data.set(prior.values);
      used = prior.values.length;
    }
    const commands = prior ? Array.from(prior.words) : [],
      objects = [];
    const clock = globalThis.__native?.clock ?? (() => globalThis.performance?.now());
    const start = clock();
    if (mixedObjects) {
      // Reuse the scene traversal and frustum test from the opaque pass.
      for (const item of mixedObjects) objects.push(item);
      eye.setFromMatrixPosition(camera.matrixWorld);
    } else {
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
    const stream =
      !preserve && !mixedObjects && backend.target_draw_compact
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
      data[39] = target?.height ?? canvas.height;
      used = 40;
    }
    let triangles = 0,
      calls = 0;
    for (const { o, m } of objects) {
      requireValue(!m.isRawShaderMaterial, 'RawShaderMaterial is unsupported');
      requireValue(
        !o.isSkinnedMesh && !o.morphTargetInfluences?.length,
        'shader skinning and morph targets are unsupported',
      );
      requireValue(
        !m.onBeforeCompile || m.onBeforeCompile === Material.prototype.onBeforeCompile,
        m.type +
          ' ' +
          (m.name || '#' + m.id) +
          ' on ' +
          (o.name || '#' + o.id) +
          ' (target ' +
          id +
          '): onBeforeCompile is unsupported. Use ShaderMaterial with explicit GLSL.',
      );
      const g = o.geometry,
        start = g.drawRange.start;
      const count = Math.min(g.drawRange.count, (g.index ?? g.attributes.position).count - start);
      if (count <= 0) continue;
      const shader = m.isShaderMaterial
        ? m
        : basic(m, o.isInstancedMesh, !target, !!o.instanceColor);
      let p;
      try {
        p = this.#program(m, shader, target, id, o);
      } catch (error) {
        const location = target ? 'target ' + id : 'canvas';
        throw Error(
          m.type +
            ' ' +
            (m.name || '#' + m.id) +
            ' on ' +
            (o.name || '#' + o.id) +
            ' (' +
            location +
            '): ' +
            (error?.message ?? error),
        );
      }
      requireValue(!o[instanceSource], 'Bound instances require the standard material path');
      let n = o.isInstancedMesh ? o.count : 1;
      if (!o.isInstancedMesh && g.isInstancedBufferGeometry) {
        n = g.instanceCount;
        if (n === Infinity) {
          const a = g.getAttribute(p.instanceNames[0]);
          requireValue(a, 'set instanceCount for geometry without instance attributes');
          n = a.count * a.meshPerAttribute;
        }
        if (!n) continue;
      }
      const handles = this.#mesh(o, p, n);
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
        data[offset + 83] = target?.height ?? canvas.height;
      }
      if (p.uniforms.size) {
        const array = data.subarray(offset + (stream ? 41 : 0), end);
        const base = stream ? 21 : 0;
        for (const [key, { slot, n, type, array: isArray }] of p.uniforms) {
          const value = shader.uniforms[key]?.value;
          const index = (slot - base) * 4;
          if (type === 'mat4') {
            if (ArrayBuffer.isView(value) || typeof value?.[0] === 'number') {
              requireValue(value.length === n * 16, 'invalid mat4 uniform ' + key);
              array.set(value, index);
            } else {
              for (let i = 0; i < n; i++) {
                const v = isArray ? value?.[i] : value;
                requireValue(v?.isMatrix4, 'invalid mat4 uniform ' + key);
                array.set(v.elements, index + 16 * i);
              }
            }
            continue;
          }
          // WebGL accepts both densely packed arrays and individual vectors.
          // The uniform block pads each GLSL element to a vec4 boundary.
          const width = widths[type];
          const flat = ArrayBuffer.isView(value) || typeof value?.[0] === 'number';
          if (flat) requireValue(value.length === n * width, 'invalid ' + type + ' uniform ' + key);
          for (let i = 0; i < n; i++) {
            const dst = index + i * 4;
            const v = isArray ? value?.[i] : value;
            if (flat) {
              for (let j = 0; j < width; j++) array[dst + j] = value[i * width + j];
            } else if (width === 1 && typeof v === 'number') array[dst] = v;
            else if (
              (width === 2 && v?.isVector2) ||
              (width === 3 && (v?.isVector3 || v?.isColor)) ||
              (width === 4 && (v?.isVector4 || v?.isQuaternion))
            )
              v.toArray(array, dst);
            else requireValue(false, 'missing or invalid ' + type + ' uniform ' + key);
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
        let handle;
        try {
          handle = this.#image(texture);
        } catch (e) {
          throw Error(
            m.type +
              ' ' +
              (m.name || '#' + m.id) +
              ' on ' +
              (o.name || '#' + o.id) +
              ' uniform ' +
              key +
              ': ' +
              e.message,
          );
        }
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
    if (mixedObjects) {
      backend.target_layer(id, words, data.subarray(0, used));
    } else if (stream) {
      // An exception or rejected submission invalidates the producer's
      // snapshot. The next pass resends every row.
      stream.draws = null;
      if (!backend.target_draw_compact(id, calls, words, data.subarray(0, used))) return;
      stream.draws = next;
    } else {
      if (!backend.target_draw(id, canvas.width, canvas.height, words, data.subarray(0, used), !!prior))
        return;
      if (preserve) this.#layers = {
        width: canvas.width, height: canvas.height, count: (prior?.count ?? 0) + 1,
        words, values: data.slice(0, used),
      };
    }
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
