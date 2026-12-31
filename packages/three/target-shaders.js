// Translate the supported GLSL ES subset and reflect its input layout.
// The host validates both stages with Naga before installing a program.
import { SRGBColorSpace } from './three.core.js';
import { shaderSampling } from './texture-sampling.js';
import { requireValue } from './target-validation.js';

// The seven source switches are bounded. Keep GLSL strings only, never
// a material, color or texture from a previous draw.
const basicSources = [];
export function basic(m, instanced, screen, colored, samples) {
  // The linear output of an sRGB UI texture must be encoded once when
  // composing directly to the display. Intermediate targets stay linear.
  const encode =
    screen &&
    (m.map?.isRenderTargetTexture ||
      (m.toneMapped === false && m.map?.colorSpace === SRGBColorSpace));
  const uniforms = {
    tint: { value: m.color },
    opacity: { value: m.opacity },
    map: { value: m.map },
    cutoff: { value: m.alphaTest },
  };
  const mapped = !!uniforms.map.value;
  const alpha = uniforms.cutoff.value > 0;
  const coverage = alpha && m.alphaToCoverage && samples === 4;
  const premultiply = m.premultipliedAlpha;
  const key = (instanced ? 1 : 0) | (colored ? 2 : 0) | (mapped ? 4 : 0) |
    (alpha ? 8 : 0) | (coverage ? 16 : 0) | (encode ? 32 : 0) | (premultiply ? 64 : 0);
  const source = basicSources[key] ??= {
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
      (mapped ? 'uniform sampler2D map;' : '') +
      (alpha ? 'uniform float cutoff;' : '') +
      'void main(){vec4 pixel=vec4(tint,opacity)' +
      (colored ? '*vec4(vInstance,1.0)' : '') +
      (mapped ? '*texture2D(map,vUv)' : '') +
      (alpha
        ? coverage
          ? ';pixel.a=smoothstep(cutoff,cutoff+max(1e-6,fwidth(pixel.a)),pixel.a);if(pixel.a<=0.0) discard'
          : ';if(pixel.a<cutoff) discard'
        : '') +
      (encode
        ? ';vec3 c=max(pixel.rgb,vec3(0.0));vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;' +
          'pixel.rgb=mix(c*12.92,high,step(vec3(0.0031308),c))'
        : '') +
      (premultiply ? ';pixel.rgb*=pixel.a' : '') +
      ';gl_FragColor=pixel;}',
  };
  return { uniforms, vertexShader: source.vertexShader, fragmentShader: source.fragmentShader };
}
export const widths = { float: 1, vec2: 2, vec3: 3, vec4: 4 };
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

function translate(m, instanced, colored, screen, count) {
  const clean = (s) =>
    s
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
      .replace(/precision\s+\w+\s+(?:float|int)\s*;/g, '');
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
  fs = fs.replace(
    /^[ \t]*#include\s*<colorspace_fragment>/gm,
    screen
      ? '{vec3 c=max(gl_FragColor.rgb,vec3(0.0));vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;' +
          'gl_FragColor.rgb=mix(c*12.92,high,step(vec3(0.0031308),c));}'
      : '',
  );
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
  const raw = !!m.isRawShaderMaterial;
  const declared = new Set();
  vs = vary(vs, 'out').replace(/\battribute\s+(\w+)\s+(\w+)\s*;/g, (_, type, name) => {
    if (raw && attrs.has(name)) {
      requireValue(
        !declared.has(name) && attrs.get(name) === widths[type],
        'RawShaderMaterial has duplicate or incompatible attribute ' + name,
      );
      declared.add(name);
      return '';
    }
    requireValue(Object.hasOwn(widths, type) && !attrs.has(name), 'unsupported attribute ' + name);
    attrs.set(name, widths[type]);
    return '';
  });
  if (raw)
    requireValue(declared.has('position'), 'RawShaderMaterial requires attribute vec3 position');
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
      if (raw && (matrices.includes(name) || name === 'cameraPosition')) {
        const expected =
          name === 'cameraPosition' ? 'vec3' : name === 'normalMatrix' ? 'mat3' : 'mat4';
        requireValue(
          type === expected && !dim,
          'RawShaderMaterial requires uniform ' + expected + ' ' + name,
        );
        continue;
      }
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
    const mode = shaderSampling(m.uniforms[name]?.value);
    const texcoord = mode & 1 ? 'vec2(tc.x,1.0-tc.y)' : 'tc';
    const levels = mode & (128 | 4096);
    const implicitLod = levels || mode & 2048;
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
          ': explicit textureLod needs an automatic or complete manual mipmaps chain. Use texture2D for single-level input.',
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
  const outputs = new Set();
  fs = fs.replace(/\bgl_FragData\s*\[\s*(\d+)\s*\]/g, (_, index) => {
    requireValue(+index < count, 'MRT output index exceeds target count');
    outputs.add(+index);
    return +index ? 'tideColor' + Number(index) : 'tideColor';
  });
  if (count > 1) requireValue(outputs.size === count, 'Write every MRT attachment with gl_FragData[i]');
  const fragment =
    header +
    (m.premultipliedAlpha && !m.defines?.PREMULTIPLIED_ALPHA
      ? '#define PREMULTIPLIED_ALPHA 1\n'
      : '') +
    Array.from({length:count}, (_,i) =>
      'layout(location=' + i + ') out vec4 tideColor' + (i || '') + ';\n').join('') +
    fs.replace(/\bgl_FragColor\b/g, 'tideColor');
  return { attrs, uniforms, samplers, slots, vertex, fragment };
}

export function translateProgram(shader, mesh, columns, screen, count = 1) {
  const instanced = !!mesh.isInstancedMesh;
  const p = translate(shader, instanced, instanced && !!mesh.instanceColor, screen, count);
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
  p.layout = layout;
  return p;
}
