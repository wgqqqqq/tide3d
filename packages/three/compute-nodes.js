// TSL subset for per-index storage updates. A connected set of programs shares
// a single GPU allocation. Queue uniforms by value, then dispatch in submission
// order when the matching billboard stream is consumed. No CPU readback.
import {
  NodeExpression,
  asNode,
  widthOf,
  expressionScope,
  conditionalWrites,
} from './node-expressions.js';
import { SpriteMaterial, MeshBasicMaterial, PlaneGeometry, InstancedMesh } from './three.core.js';
import { instanceSource } from './instances.js';

export const instanceIndex = new NodeExpression('index');
export const hash = (x) => new NodeExpression('hash', [asNode(x)]);
export const shapeCircle = () => new NodeExpression('circle');
const limit = 64;
let block,
  sequence = 0;
function record(fn) {
  const prev = block;
  block = [];
  try {
    fn();
    return block;
  } finally {
    block = prev;
  }
}
function emit(stmt) {
  if (!block) throw Error('Storage statements must be inside Fn');
  block.push(stmt);
}
export function If(test, fn) {
  if (!block) throw Error('If must be inside Fn');
  const condition = asNode(test);
  let body;
  const locals = conditionalWrites(condition, () => {
    body = record(fn);
  });
  if (body.length && locals) throw TypeError('Cannot mix storage and local writes in If');
  if (body.length) emit({ test: condition, body });
}
class Ref extends NodeExpression {
  constructor(array) {
    super('ref', [], array);
  }
  assign(value) {
    emit({ to: this, rhs: asNode(value) });
    return this;
  }
  addAssign(value) {
    return this.assign(this.add(value));
  }
  mulAssign(value) {
    return this.assign(this.mul(value));
  }
}
for (const key of ['x', 'y', 'z'])
  Object.defineProperty(Ref.prototype, key, {
    get() {
      return new NodeExpression(key, [this]);
    },
    set(v) {
      emit({ to: this[key], rhs: asNode(v) });
    },
  });
export function instancedArray(count, type) {
  if (!Number.isSafeInteger(count) || count < 1 || type !== 'vec3')
    throw TypeError('Expected a nonempty vec3 storage array');
  return {
    count,
    programs: new Set(),
    element(index) {
      if (index !== instanceIndex) throw TypeError('Only per-instance storage is supported');
      return new Ref(this);
    },
    toAttribute() {
      return new Ref(this);
    },
  };
}
function visit(body, arrays, uniforms) {
  const walk = (x) => {
    if (x.op === 'ref') arrays.add(x.value);
    if (x.op === 'uniform') uniforms.set(x, widthOf(x.value));
    x.args.forEach(walk);
  };
  for (const stmt of body) {
    if (stmt.body) {
      walk(stmt.test);
      visit(stmt.body, arrays, uniforms);
    } else {
      walk(stmt.to);
      walk(stmt.rhs);
    }
  }
}
function program(body, count) {
  const arrays = new Set(),
    uniforms = new Map();
  visit(body, arrays, uniforms);
  if (!arrays.size || [...arrays].some((a) => a.count !== count))
    throw RangeError('Storage and dispatch counts must match');
  const p = {
    isGpuKernel: true,
    body,
    arrays,
    uniforms,
    queue: [],
    setName(name) {
      this.name = name;
      return this;
    },
    [Symbol.for('tide3d.compute')](backend, steps) {
      if (!Number.isInteger(steps) || steps < 1 || steps + this.queue.length > limit)
        throw RangeError('Render storage sprites at least once per 64 dispatches');
      if ([...arrays].some((a) => a.owner && !a.active?.has(this)))
        throw Error('Define all compute passes before first draw');
      const host = backend.kernelOwner ?? backend;
      const args = [];
      for (const [u, width] of uniforms) {
        if (widthOf(u.value) !== width) throw TypeError('Uniform type changed');
        if (width === 1) args.push(u.value);
        else args.push(...u.value.toArray());
      }
      for (let j = 0; j < steps; j++) this.queue.push({ host, args, sequence: sequence++ });
    },
  };
  for (const a of arrays) a.programs.add(p);
  return p;
}
export function Fn(fn) {
  return (...args) => {
    let result;
    const body = record(() => {
      result = expressionScope(() => fn(args));
    });
    if (!body.length && result != null) return asNode(result);
    return { compute: (count) => program(body, count) };
  };
}

function compile(p, arrays) {
  const offsets = new Map();
  let n = 1;
  for (const [u, w] of p.uniforms) {
    offsets.set(u, n);
    n += w;
  }
  const binary = { add: '+', sub: '-', mul: '*', div: '/', mod: '%', lessThan: '<' };
  const expr = (x) => {
    const op = x.op;
    if (op === 'index') return 'f32(i)';
    if (op === 'ref') return 'v' + arrays.indexOf(x.value);
    if (op === 'uniform') {
      const k = offsets.get(x),
        w = p.uniforms.get(x);
      const components = Array.from({ length: w }, (_, j) => `ctrl[at+${k + j}u]`);
      return w === 1 ? components[0] : `vec${w}f(${components})`;
    }
    const args = x.args.map(expr);
    if (['x', 'y', 'z'].includes(op)) return args[0] + '.' + op;
    // The r188 index is u32. Integer division and remainder must truncate
    // the scalar operand before the operation, not after converting to float.
    if (x.args[0]?.op === 'index' && (op === 'div' || op === 'mod'))
      return `f32(i ${binary[op]} u32(${args[1]}))`;
    if (Object.hasOwn(binary, op)) return `(${args[0]} ${binary[op]} ${args[1]})`;
    if (op === 'negate') return `(-${args[0]})`;
    if (op === 'var') return args[0];
    if (op === 'hash') return `pcg(u32(${args[0]}))`;
    if (['max', 'min', 'normalize', 'distance', 'abs', 'sin', 'cos', 'dot', 'vec3'].includes(op))
      return `${op === 'vec3' ? 'vec3f' : op}(${args})`;
    throw TypeError('Unsupported storage operation ' + op);
  };
  const render = (body) =>
    body
      .map((s) =>
        s.body ? `if(${expr(s.test)}){${render(s.body)}}` : `${expr(s.to)}=${expr(s.rhs)};`,
      )
      .join('\n');
  return { code: render(p.body), size: n };
}

function createGraph(material) {
  const position = material.positionNode;
  let color = material.colorNode;
  const tint = color?.op === 'mul' && color.args[0].op === 'uv';
  if (tint) color = color.args[1];
  if (
    position?.op !== 'ref' ||
    color?.op !== 'ref' ||
    material.opacityNode?.op !== 'circle' ||
    material.scaleNode?.op !== 'uniform'
  )
    throw TypeError(
      'Storage sprites require position and color arrays, scalar scale and circle coverage',
    );
  const pool = new Set([position.value, color.value]),
    list = new Set();
  for (const a of pool)
    for (const p of a.programs) {
      list.add(p);
      for (const other of p.arrays) pool.add(other);
    }
  const arrays = [...pool],
    programs = [...list],
    count = position.value.count;
  if (arrays.some((a) => a.owner && a.owner !== material))
    throw Error('A storage graph must have one billboard consumer');
  if (!programs.length || arrays.some((a) => a.count !== count))
    throw Error('Invalid sprite storage graph');
  const passes = programs.map((p) => compile(p, arrays)),
    stride = Math.max(...passes.map((p) => p.size));
  const shader = `
 @group(0) @binding(0) var<storage,read_write> state: array<vec4f>;
 @group(0) @binding(2) var<storage,read> ctrl: array<f32>;
 @group(0) @binding(3) var<storage,read_write> matrices: array<u32>;
 @group(0) @binding(5) var<uniform> config: vec4u;
 // PCG RXS-M-XS (same permutation as three.js Hash).
 fn pcg(seed:u32)->f32{
 let s=seed*747796405u+2891336453u;
 let w=((s>>((s>>28u)+4u))^s)*277803737u;
 return f32((w>>22u)^w)*(1.0/4294967296.0);
 }
 @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) idx:vec3u){
 let i=idx.x;
 if i>=config.z {return;}
 let base=i*${arrays.length}u;
 ${arrays.map((_, i) => 'var v' + i + '=state[base+' + i + 'u].xyz;').join('\n')}
 for(var j=0u;j<u32(ctrl[3]);j++){
 let at=12u+j*${stride}u;
 switch u32(ctrl[at]){
 ${passes.map(({ code }, i) => 'case ' + i + 'u:{' + code + '}').join('\n')}
 default:{}
 }
 }
 ${arrays.map((_, i) => 'state[base+' + i + 'u]=vec4f(v' + i + ',0.);').join('\n')}
 let start=i*17u;
 for(var k=0u;k<12u;k++){matrices[start+k]=select(bitcast<u32>(ctrl[k]),0u,k==3u);}
 let origin=v${arrays.indexOf(position.value)};
 matrices[start+12u]=bitcast<u32>(origin.x);
 matrices[start+13u]=bitcast<u32>(origin.y);
 matrices[start+14u]=bitcast<u32>(origin.z);
 matrices[start+15u]=0x3f800000u;
 let c=clamp(v${arrays.indexOf(color.value)},vec3f(0.),vec3f(1.));
 let srgb=select(1.055*pow(c,vec3f(1./2.4))-0.055,c*12.92,c<=vec3f(0.0031308));
 matrices[start+16u]=(config.y<<24u)|pack4x8unorm(vec4f(srgb,0.));
 }`;
  // ctrl[0] is camera right.x. The affine padding at [3] carries the
  // dispatch count and is cleared as the columns are written.
  const controls = new Float32Array(12 + limit * stride),
    words = new Uint32Array(controls.buffer);
  let resident, owner;
  for (const a of arrays) {
    a.owner = material;
    a.active = list;
  }
  return {
    tint,
    count,
    programs,
    release() {
      resident?.free();
      resident = owner = undefined;
      for (const a of arrays) {
        delete a.owner;
        delete a.active;
      }
      for (const p of programs) p.queue.length = 0;
    },
    submit(backend, batch, slot, counters) {
      const host = backend.kernelOwner ?? backend;
      const work = programs
        .flatMap((p, index) => p.queue.map((q) => ({ ...q, index })))
        .sort((a, b) => a.sequence - b.sequence);
      if (work.length > limit) throw RangeError('Too many storage dispatches per draw');
      if ((owner && owner !== host) || work.some((q) => q.host !== host))
        throw Error('Sprite storage belongs to another renderer');
      controls[3] = work.length;
      work.forEach(({ args, index }, j) => {
        const at = 12 + j * stride;
        controls[at] = index;
        controls.set(args, at + 1);
      });
      let bytes = words.byteLength;
      if (!resident) {
        const state = new Uint32Array(count * arrays.length * 4);
        bytes += state.byteLength + 4;
        resident = host.create_kernel(
          shader,
          Math.ceil(count / 64),
          state,
          new Uint32Array(1),
          words,
          1,
        );
        owner = host;
      } else resident.controls(words);
      bytes += resident.submit
        ? resident.submit(batch.id, slot, count, 1)
        : host.run_kernel(resident, batch.id, slot, count, 1);
      programs.forEach((p) => (p.queue.length = 0));
      counters.boundInstances += count;
      return bytes;
    },
    update(camera, size) {
      if (!Number.isFinite(size)) throw TypeError('Sprite size must be a scalar uniform');
      controls.set(camera.matrixWorld.elements.slice(0, 12).map((x) => x * size));
    },
  };
}
function billboard(graph) {
  // Evaluate shapeCircle and the optional UV tint directly at fragment
  // coordinates. The coverage derivative depends on projected sprite size.
  const material = new MeshBasicMaterial();
  material[Symbol.for('tide3d.circleCoverage')] = graph.tint ? 6 : 2;
  const mesh = new InstancedMesh(new PlaneGeometry(1, 1), material, graph.count);
  mesh.frustumCulled = false;
  const matrix = mesh.instanceMatrix;
  mesh[instanceSource] = {
    kind: 'kernel',
    count: graph.count,
    capacity: graph.count,
    submit: graph.submit,
    matrix,
    version: matrix.version,
    array: matrix.array,
    revision: 0,
  };
  return mesh;
}

export class SpriteNodeMaterial extends SpriteMaterial {
  isSpriteNodeMaterial = true;
  #graph;
  #mesh;
  [Symbol.for('tide3d.spriteInstances')](sprite, camera) {
    if (!this.#graph) {
      this.#graph = createGraph(this);
      this.#mesh = billboard(this.#graph);
    }
    const graph = this.#graph;
    if (sprite.count !== graph.count) throw RangeError('Expected one sprite per storage element');
    const material = this.#mesh.material;
    material.visible = this.visible;
    material.transparent = this.transparent;
    material.alphaToCoverage = this.alphaToCoverage;
    material.alphaTest = this.alphaTest;
    material.blending = this.blending;
    material.depthTest = this.depthTest;
    material.depthWrite = this.depthWrite;
    material.fog = this.fog;
    material.toneMapped = this.toneMapped;
    graph.update(camera, this.scaleNode.value);
    this.#mesh[instanceSource].revision++;
    return this.#mesh;
  }
  dispose() {
    this.#graph?.release();
    if (this.#mesh) {
      this.#mesh.geometry.dispose();
      this.#mesh.material.dispose();
      this.#mesh.dispose();
    }
    this.#mesh = this.#graph = undefined;
    super.dispose();
  }
}
