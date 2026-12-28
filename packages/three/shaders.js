// Portable ShaderMaterial subset. Run straight-line fragment math once at each
// vertex. The native pipeline interpolates the resulting linear RGB. This is
// intentionally approximate for nonlinear and high-frequency fragment effects.
// Never execute shader text as JavaScript, even on hosts that permit eval.
import {
  BufferAttribute,
  BufferGeometry,
  MeshBasicMaterial,
  MirroredRepeatWrapping,
  RepeatWrapping,
  SRGBColorSpace,
} from './three.core.js';

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
const widths = new Map([
  ['float', 1],
  ['vec2', 2],
  ['vec3', 3],
  ['vec4', 4],
]);
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(x, lo));
const functions = new Map([
  ['+', (x, y) => x + y],
  ['-', (x, y) => x - y],
  ['*', (x, y) => x * y],
  ['/', (x, y) => x / y],
  ['abs', Math.abs],
  ['sqrt', Math.sqrt],
  ['sin', Math.sin],
  ['cos', Math.cos],
  ['acos', Math.acos],
  ['asin', Math.asin],
  ['exp', Math.exp],
  ['floor', Math.floor],
  ['fract', (x) => x - Math.floor(x)],
  ['max', Math.max],
  ['min', Math.min],
  ['pow', Math.pow],
  ['mod', (x, y) => x - y * Math.floor(x / y)],
  ['step', (e, x) => (x < e ? 0 : 1)],
  ['mix', (x, y, k) => x + (y - x) * k],
  ['clamp', (x, lo, hi) => clamp(x, lo, hi)],
  [
    'smoothstep',
    (a, b, x) => {
      const t = clamp((x - a) / (b - a));
      return t * t * (3 - 2 * t);
    },
  ],
]);

function tokenize(source) {
  check(source.length <= 32768, 'GLSL source too large');
  const token =
    /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[a-zA-Z_]\w*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[+*\/-]=?|[=,;.{}()]/gy;
  const out = [];
  for (let i = 0; i < source.length; ) {
    const m = token.exec(source);
    check(m, 'unsupported GLSL syntax at ' + i);
    if (!/^\s|^\/[/*]/.test(m[0])) out.push(m[0]);
    i = token.lastIndex;
  }
  return out;
}

// Pass-through attributes only. A displaced vertex must never silently render
// in its original location. Preserve far-depth projections for the GPU.
function vertexInputs(source) {
  const text = tokenize(source).join(' ');
  const main =
    /^((?:varying (?:vec[234]|float) \w+ ; )*)void main \( (?:void )?\) \{ (.*) \}$/.exec(text);
  check(main, 'unsupported vertex declarations');
  const inputs = new Map();
  const types = new Map(
    [...main[1].matchAll(/varying (\w+) (\w+) ;/g)].map((m) => [m[2], widths.get(m[1])]),
  );
  const body = main[2].split(' ;');
  let projected = false,
    farDepth = false;
  for (const raw of body) {
    const s = raw.trim();
    if (!s) continue;
    if (
      /^gl_Position = projectionMatrix \* modelViewMatrix \* vec4 \( position , 1(?:\.0*)? \)$/.test(
        s,
      )
    ) {
      check(!projected, 'multiple vertex projections');
      projected = true;
    } else if (s === 'gl_Position . z = gl_Position . w' && projected) farDepth = true;
    else {
      const m = /^(\w+) = (\w+)$/.exec(s);
      check(m && types.has(m[1]), 'unsupported vertex expression');
      inputs.set(m[1], { name: m[2], size: types.get(m[1]) });
    }
  }
  check(projected, 'missing model-view projection');
  return { inputs, farDepth };
}

// Numeric registers are allocated at compile time. Variable assignment and
// swizzles remap register indices. No per-sample vector allocations are needed.
function compile(material) {
  const { inputs, farDepth } = vertexInputs(material.vertexShader);
  const tokens = tokenize(
    material.fragmentShader.replace(/#include\s*<colorspace_fragment>\s*(?=\}\s*$)/, ''),
  );
  const initial = [],
    ops = [],
    uniforms = [],
    attributes = [],
    functionsByName = new Map(),
    globals = new Map();
  let stack,
    idx = 0,
    steps = 0,
    depth = 0;
  const next = () => tokens[idx++];
  const identifier = () => {
    const name = next();
    check(name && /^[a-zA-Z_]\w*$/.test(name), 'expected GLSL identifier');
    return name;
  };
  const accept = (s) => tokens[idx] === s && ++idx;
  const expect = (s) => check(accept(s), 'expected ' + s + ' at GLSL token ' + idx);
  function register(initialValue = 0) {
    check(initial.length < 4096, 'GLSL register limit');
    return initial.push(initialValue) - 1;
  }
  const vector = (n) => Array.from({ length: n }, () => register());
  function emit(fn) {
    const slot = register();
    ops.push(() => {
      stack[slot] = fn();
    });
    return slot;
  }
  function apply(name, args) {
    if (widths.has(name)) {
      check(
        args.every((v) => v.length > 0),
        'expected numeric constructor arguments',
      );
      const result = args.flat(),
        width = widths.get(name);
      check(result.length === 1 || result.length === width, 'invalid ' + name + ' constructor');
      return result.length === 1 ? Array(width).fill(result[0]) : result;
    }
    const [x, y] = args;
    if (name === 'texture2D') {
      check(args.length === 2 && x.sampler && y.length === 2, 'expected sampler2D and vec2');
      const dest = vector(4);
      ops.push(() => x.sample(stack[y[0]], stack[y[1]], stack, dest[0]));
      return dest;
    }
    if (functionsByName.has(name)) {
      const fn = functionsByName.get(name);
      check(fn.params.length === args.length && !fn.active, 'invalid or recursive GLSL call');
      const local = new Map(globals);
      fn.params.forEach(([key, n], i) => {
        check(args[i].length === n, 'invalid function parameter');
        local.set(key, args[i]);
      });
      const saved = idx;
      idx = fn.start;
      fn.active = true;
      const value = body(local, false);
      check(value.length === fn.size, 'wrong GLSL return type');
      idx = saved;
      fn.active = false;
      return value;
    }
    check(args.length && args.every((a) => a.length > 0), 'expected numeric arguments');
    if (name === 'dot' || name === 'length' || name === 'normalize') {
      const rhs = name === 'dot' ? y : x;
      check(args.length === (name === 'dot' ? 2 : 1) && rhs.length === x.length, 'invalid ' + name);
      const sum = emit(() => {
        let v = 0;
        for (let i = 0; i < x.length; i++) v += stack[x[i]] * stack[rhs[i]];
        return name === 'dot' ? v : Math.sqrt(v);
      });
      return name === 'normalize' ? apply('/', [x, [sum]]) : [sum];
    }
    const fn = name === 'atan' ? (args.length === 1 ? Math.atan : Math.atan2) : functions.get(name);
    check(fn && args.length === fn.length, 'unsupported GLSL operation ' + name);
    const size = Math.max(...args.map((a) => a.length));
    check(
      args.every((a) => a.length === 1 || a.length === size),
      'mismatched vector widths',
    );
    return Array.from({ length: size }, (_, i) => {
      const [a, b, c] = args.map((v) => v[v.length === 1 ? 0 : i]);
      // Arithmetic dominates large vertex programs on interpreter-only hosts.
      const d = register();
      if (name === '+') ops.push(() => (stack[d] = stack[a] + stack[b]));
      else if (name === '-') ops.push(() => (stack[d] = stack[a] - stack[b]));
      else if (name === '*') ops.push(() => (stack[d] = stack[a] * stack[b]));
      else if (name === '/') ops.push(() => (stack[d] = stack[a] / stack[b]));
      else if (c !== undefined) ops.push(() => (stack[d] = fn(stack[a], stack[b], stack[c])));
      else if (b !== undefined) ops.push(() => (stack[d] = fn(stack[a], stack[b])));
      else ops.push(() => (stack[d] = fn(stack[a])));
      return d;
    });
  }
  function expression(scope, min = 0) {
    check(++depth < 64 && ++steps < 8192, 'GLSL expression limit');
    const key = next();
    let v;
    if (key === '(') {
      v = expression(scope);
      expect(')');
    } else if (key === '-') v = apply('*', [[register(-1)], expression(scope, 3)]);
    else if (Number.isFinite(Number(key))) v = [register(Number(key))];
    else if (accept('(')) {
      const args = [];
      if (!accept(')')) {
        do {
          args.push(expression(scope));
        } while (accept(','));
        expect(')');
      }
      v = apply(key, args);
    } else v = scope.get(key);
    check(v, 'unknown GLSL variable ' + key);
    if (accept('.')) {
      const mask = identifier();
      check(/^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(mask), 'unsupported swizzle');
      v = [...mask].map((ch) => v['xyzwrgba'.indexOf(ch) % 4]);
      check(
        v.every((i) => i !== undefined),
        'invalid swizzle',
      );
    }
    for (;;) {
      const op = tokens[idx],
        priority = op === '+' || op === '-' ? 1 : op === '*' || op === '/' ? 2 : 0;
      if (priority <= min) break;
      idx++;
      v = apply(op, [v, expression(scope, priority)]);
    }
    depth--;
    return v;
  }
  function body(scope, main) {
    expect('{');
    let output;
    while (!accept('}')) {
      if (accept('return')) {
        check(!main, 'unsupported return from main');
        output = expression(scope);
        expect(';');
        expect('}');
        break;
      }
      const declaration = widths.has(tokens[idx]) ? widths.get(next()) : 0;
      const name = identifier(),
        assignment = next(),
        prior = scope.get(name);
      check(['=', '+=', '-=', '*=', '/='].includes(assignment), 'unsupported statement ' + name);
      check(
        declaration || prior || (main && name === 'gl_FragColor'),
        'unknown assignment ' + name,
      );
      let value = expression(scope);
      if (assignment !== '=') {
        check(prior, 'invalid compound assignment');
        value = apply(assignment[0], [prior, value]);
      }
      check(value.length === (declaration || prior?.length || 4), 'invalid width for ' + name);
      if (name === 'gl_FragColor') output = value;
      scope.set(name, value);
      expect(';');
    }
    check(output, 'missing GLSL output');
    return output;
  }
  if (tokens.includes('cameraPosition')) {
    const slots = vector(3);
    globals.set('cameraPosition', slots);
    uniforms.push({ camera: true, slots });
  }
  let result;
  while (idx < tokens.length) {
    const keyword = identifier();
    if (keyword === 'void') {
      expect('main');
      expect('(');
      accept('void');
      expect(')');
      result = body(new Map(globals), true);
      check(result.length === 4 && idx === tokens.length, 'expected final vec4 output');
    } else if (keyword === 'varying' || keyword === 'uniform') {
      const type = identifier(),
        name = identifier();
      expect(';');
      const n = widths.get(type),
        slots = n ? vector(n) : { sampler: true };
      if (keyword === 'uniform') {
        check(n || type === 'sampler2D', 'unsupported uniform ' + type);
        uniforms.push({ name, slots });
      } else {
        const field = inputs.get(name);
        check(field && n === field.size, 'unbound varying ' + name);
        attributes.push({ ...field, slots });
      }
      globals.set(name, slots);
    } else {
      check(widths.has(keyword), 'unsupported declaration ' + keyword);
      const name = identifier(),
        params = [];
      expect('(');
      if (!accept(')')) {
        do {
          const size = widths.get(next());
          check(size, 'invalid function type');
          params.push([identifier(), size]);
        } while (accept(','));
        expect(')');
      }
      functionsByName.set(name, { size: widths.get(keyword), params, start: idx });
      expect('{');
      while (!accept('}')) check(next() && tokens[idx - 1] !== '{', 'unsupported function block');
    }
  }
  check(result, 'missing fragment main');
  stack = new Float32Array(initial);
  return { attributes, uniforms, farDepth, stack, ops, result };
}

const decoded = new WeakMap(),
  cache = new WeakMap();
const linear = Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
function wrap(x, mode) {
  if (mode === RepeatWrapping) return x - Math.floor(x);
  if (mode === MirroredRepeatWrapping) return 1 - Math.abs(x - 2 * Math.floor(x / 2) - 1);
  return clamp(x);
}
// Sample the base level. RGBA8 is decoded once per texture version.
function sampler(texture, pixels) {
  let record = decoded.get(texture);
  if (
    !record ||
    record.image !== texture.image ||
    record.version !== texture.version ||
    record.sourceVersion !== texture.source?.version
  ) {
    const [w, h, data] = pixels(texture);
    check(w && h && data.length === 4 * w * h, 'sampler2D pixels unavailable');
    record = {
      image: texture.image,
      version: texture.version,
      sourceVersion: texture.source?.version,
      sample(u, v, out, start) {
        const x = wrap(u, texture.wrapS),
          y = wrap(v, texture.wrapT);
        const offset =
          4 *
          (Math.min(w - 1, Math.floor(x * w)) +
            w * Math.min(h - 1, Math.floor((texture.flipY ? 1 - y : y) * h)));
        const srgb = texture.colorSpace === SRGBColorSpace;
        for (let j = 0; j < 3; j++)
          out[start + j] = srgb ? linear[data[offset + j]] : data[offset + j] / 255;
        out[start + 3] = data[offset + 3] / 255;
      },
    };
    decoded.set(texture, record);
  }
  return record.sample;
}

function bind(program, material, source, camera, pixels) {
  const { attributes, uniforms } = program;
  const vars = [],
    stamp = [material.version, source.attributes.position, source.attributes.position.count];
  for (const { name, size } of attributes) {
    const attr = source.attributes[name];
    check(
      attr && attr.itemSize === size && attr.count === source.attributes.position.count,
      'missing attribute ' + name,
    );
    stamp.push(attr, attr.data?.version ?? attr.version);
  }
  for (const { name, slots, camera: eye } of uniforms) {
    const v = eye ? camera.matrixWorld.elements.slice(12, 15) : material.uniforms[name]?.value;
    if (slots.sampler) {
      check(
        v?.isTexture && !v.isCubeTexture && !v.isRenderTargetTexture,
        'expected 2D texture ' + name,
      );
      slots.sample = sampler(v, pixels);
      stamp.push(v, v.image, v.version, v.source?.version, v.wrapS, v.wrapT, v.flipY, v.colorSpace);
    } else {
      const values = typeof v === 'number' ? [v] : (v?.toArray?.() ?? v);
      check(
        values?.length === slots.length && values.every(Number.isFinite),
        'invalid uniform ' + name,
      );
      vars.push(...values);
    }
  }
  return { stamp, vars };
}

function run(program, source, mesh) {
  const { stack, ops, result, uniforms } = program;
  const { colors, vars } = mesh;
  const index = source.index;
  const { start, count } = source.drawRange;
  const n = Math.min(count, (index?.count ?? colors.count) - start);
  // The GPU also uploads compacted sectors. Avoid running fragment math for
  // unused vertices, while keeping the same uniform snapshot across sectors.
  const sparse = n < colors.count;
  const key = [index, index?.version, start, n];
  if (mesh.full || same(mesh.ranges.get(source), key)) return false;
  let u = 0;
  for (const { slots } of uniforms) {
    if (!slots.sampler) for (const i of slots) stack[i] = vars[u++];
  }
  if (sparse && !mesh.filled) mesh.filled = new Uint8Array(colors.count);
  let changed = false;
  const fields = program.attributes.map(({ name, slots }) => ({
    attr: source.attributes[name],
    slots,
  }));
  const total = sparse ? n : colors.count;
  for (let k = 0; k < total; k++) {
    const i = sparse ? (index ? index.getX(k + start) : k + start) : k;
    if (mesh.filled) {
      if (mesh.filled[i]) continue;
      mesh.filled[i] = 1;
    }
    changed = true;
    for (let j = 0; j < fields.length; j++) {
      const { attr, slots } = fields[j];
      for (let k = 0; k < slots.length; k++) stack[slots[k]] = attr.getComponent(i, k);
    }
    for (let j = 0; j < ops.length; j++) ops[j]();
    const r = stack[result[0]],
      g = stack[result[1]],
      b = stack[result[2]];
    check(Number.isFinite(r + g + b), 'nonfinite shader color');
    check(stack[result[3]] === 1, 'fragment alpha requires a per-pixel pipeline');
    colors.setXYZ(i, clamp(r, 0, 4), clamp(g, 0, 4), clamp(b, 0, 4));
  }
  if (sparse) mesh.ranges.set(source, key);
  else mesh.full = true;
  return changed;
}
const same = (a, b) => a && a.length === b.length && b.every((v, i) => v === a[i]);
// Native animation clocks can be replayed or frozen independently of CPU time.
const now = () =>
  globalThis.__tideHost?.native ? Date.now() : (globalThis.performance?.now?.() ?? Date.now());

// Indexed sectors often have distinct geometries referencing identical vertex
// attributes. Cache by the tuple of input attributes, independent of indices.
function state(entry, source) {
  const pos = source.attributes.position;
  let node = entry.inputs;
  for (const { name } of entry.program.attributes) {
    const attr = source.attributes[name];
    let child = node.get(attr);
    if (!child) {
      child = new WeakMap();
      node.set(attr, child);
    }
    node = child;
  }
  let data = node.get(pos);
  if (!data || data.colors.count !== pos.count) {
    data = {
      colors: new BufferAttribute(new Float32Array(pos.count * 3), 3),
      material: new MeshBasicMaterial({ vertexColors: true, fog: false }),
      geometries: new WeakMap(),
    };
    node.set(pos, data);
  }
  return data;
}

export function bakeShader(object, material, camera, pixels) {
  try {
    check(
      !material.isRawShaderMaterial &&
        !object.isSkinnedMesh &&
        !object.isInstancedMesh &&
        !object.morphTargetInfluences,
      'unsupported shader vertex layout',
    );
    const { vertexShader, fragmentShader } = material;
    let entry = cache.get(material);
    if (!entry || entry.vertexShader !== vertexShader || entry.fragmentShader !== fragmentShader) {
      entry = { vertexShader, fragmentShader, inputs: new WeakMap() };
      try {
        entry.program = compile(material);
      } catch (e) {
        entry.reason = e.message;
      }
      cache.set(material, entry);
    }
    if (entry.reason) return { reason: entry.reason };
    const { program } = entry,
      source = object.geometry;
    const { stamp, vars } = bind(program, material, source, camera, pixels);
    const mesh = state(entry, source);
    const { geometries, colors } = mesh;
    let geometry = geometries.get(source);
    if (!geometry) {
      geometry = new BufferGeometry();
      geometries.set(source, geometry);
    }
    // Uniform-only changes are rate limited so dynamic skies and very large
    // distant meshes cannot force a geometry re-upload on every render.
    const start = now();
    const reset = !same(mesh.stamp, stamp) || (!same(mesh.vars, vars) && start >= mesh.refresh);
    if (reset) {
      mesh.vars = vars;
      mesh.ranges = new WeakMap();
      mesh.full = false;
      mesh.filled?.fill(0);
      mesh.cost = 0;
      colors.needsUpdate = true;
    }
    // If any sample fails, discard the partial cache on the next call.
    mesh.stamp = null;
    const updated = run(program, source, mesh);
    mesh.stamp = stamp;
    if (reset || updated) {
      const end = now();
      mesh.cost += end - start;
      mesh.refresh = end + Math.max(globalThis.__tideHost?.native ? 500 : 180, 12 * mesh.cost);
    }
    geometry.index = source.index;
    geometry.drawRange = source.drawRange;
    geometry.attributes = { ...source.attributes, color: colors };
    for (const key of ['depthTest', 'depthWrite', 'side', 'transparent', 'blending', 'visible'])
      mesh.material[key] = material[key];
    return { geometry, material: mesh.material, updated, farDepth: program.farDepth };
  } catch (e) {
    return { reason: String(e?.message ?? e) };
  }
}
