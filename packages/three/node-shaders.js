// Material expressions lower to the same GLSL ES path as authored ShaderMaterial.
// The renderer retains the resulting shader, sampler and instance bindings.
import { Color, ShaderMaterial, Vector3 } from './three.core.js';
import { comparisons, componentWrite, predicateWidth, widthOf } from './node-expressions.js';

const type = (w) => (w === 1 ? 'float' : 'vec' + w);
const expression = (code, w) => ({ code, w });
const vector = ({ code, w }, n) => {
  if (w === n) return code;
  if (w === 1) return 'vec' + n + '(' + code + ')';
  if (w > n) return '(' + code + ').' + 'xyzw'.slice(0, n);
  if (n === 4 && w === 3) return 'vec4(' + code + ',1.0)';
  throw TypeError('Cannot use ' + type(w) + ' as ' + type(n));
};

const vary =
  'varying vec3 vLocal; varying vec2 vUv; varying vec3 vWorld; varying vec3 vNormal; varying vec3 vTint;';
const vertex =
  vary +
  `
void main(){
  vec4 p=vec4(position,1.0);
  vec3 n=normal;
  #ifdef USE_INSTANCING
    mat3 m=mat3(instanceMatrix);
    n=m*(n/max(vec3(1e-12),vec3(dot(m[0],m[0]),dot(m[1],m[1]),dot(m[2],m[2]))));
    p=instanceMatrix*p;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vTint=instanceColor;
  #else
    vTint=vec3(1.0);
  #endif
  vUv=uv;
  vLocal=position; vWorld=(modelMatrix*p).xyz;
  vNormal=transpose(mat3(viewMatrix))*normalMatrix*n;
  gl_Position=projectionMatrix*modelViewMatrix*p;
}`;
const fullscreen = 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}';

const colorHelpers = `
vec3 saturationAdjust(vec3 c,float amount){
  return max(vec3(0.),mix(vec3(dot(c,vec3(0.2126,0.7152,0.0722))),c,amount));
}
vec3 hueAdjust(vec3 c,float a){
  vec3 k=vec3(0.57735);
  return max(vec3(0.), c*cos(a)+cross(k,c)*sin(a)+k*dot(k,c)*(1.-cos(a)));
}`;

// Forward height differences in texture space, then a surface gradient in
// world space (Mikkelsen, Bump Mapping Unparametrized Surfaces).
const bumpHelper = `
vec3 perturb(vec3 pos,vec3 n,vec2 dh){
  vec3 dx=normalize(dFdx(pos)),dy=normalize(dFdy(pos));
  vec3 rx=cross(dy,n),ry=cross(n,dx);
  float det=dot(dx,rx)*(gl_FrontFacing?1.0:-1.0);
  return normalize(abs(det)*n-sign(det)*(dh.x*rx+dh.y*ry));
}`;
const arith = { add: '+', sub: '-', mul: '*', div: '/' };

class Compiler {
  uniforms = {};
  bindings = new Map();
  names = new Map();
  vars = new Map();
  declarations = '';
  statements = '';
  helpers = '';
  outputReady = false;
  bind(name, kind, node) {
    this.declarations += 'uniform ' + kind + ' ' + name + ';\n';
    this.uniforms[name] = node;
    return name;
  }
  input(n, kind) {
    const identity = n.isLiteral ? (Object.is(n.value, -0) ? '-0' : n.value) : n;
    let key = this.names.get(identity);
    if (!key) {
      key = this.bind('nodeArg' + this.names.size, kind, n);
      this.names.set(identity, key);
    }
    return key;
  }
  emit(n, offset = '') {
    const op = n.op;
    if (op === 'uniform') {
      const width = widthOf(n.value);
      return expression(this.input(n, type(width)), width);
    }
    if (op === 'texture') {
      const map = n.value;
      if (!this.bindings.has(map)) this.bindings.set(map, n);
      const src = this.input(this.bindings.get(map), 'sampler2D');
      let coord = n.args.length ? vector(this.emit(n.args[0], offset), 2) : 'vUv';
      if (offset) coord += '+' + offset + '(' + coord + ')';
      return expression('texture2D(' + src + ',' + coord + ')', 4);
    }
    if (op === 'time') {
      if (!this.uniforms.nodeTime) this.bind('nodeTime', 'float', { value: 0 });
      return expression('nodeTime', 1);
    }
    if (op === 'frontFacing') return expression('(gl_FrontFacing?1.0:0.0)', 1);
    if (op === 'cameraPosition') return expression('cameraPosition', 3);
    if (op === 'positionLocal') return expression('vLocal', 3);
    if (op === 'positionWorld') return expression('vWorld', 3);
    if (op === 'normalWorldGeometry') return expression('worldNormal', 3);
    if (op === 'uv') return expression('vUv', 2);
    if (op === 'output') {
      if (!this.outputReady) throw Error('output may only be read in outputNode');
      return expression('nodeOutput', 4);
    }
    if (op === 'var' && !offset) {
      if (this.vars.has(n)) return this.vars.get(n);
      const a = this.emit(n.args[0]);
      const ref = expression('localNode' + this.vars.size, a.w);
      this.statements += type(a.w) + ' ' + ref.code + '=' + a.code + ';\n';
      this.vars.set(n, ref);
      return ref;
    }
    const args = n.args.map((x) => this.emit(x, offset));
    const [a, b] = args;
    const c = args.map((x) => x.code);
    if (op === 'var') return a;
    if (op.startsWith('set.')) {
      const parts = componentWrite(op, a.w, b.w).map(([slot, lane]) =>
        args[slot].w === 1 ? c[slot] : '(' + c[slot] + ').' + 'xyzw'[lane],
      );
      return expression(type(a.w) + '(' + parts.join(',') + ')', a.w);
    }
    if (op === 'select' || op === 'branchSelect') {
      const w = predicateWidth(
        op,
        args.map((x) => x.w),
      );
      if (a.w !== 1)
        return expression(
          `mix(${vector(args[2], w)},${vector(b, w)},notEqual(${a.code},vec${w}(0.0)))`,
          w,
        );
      return expression('(' + c[0] + '!=0.0?' + vector(b, w) + ':' + vector(args[2], w) + ')', w);
    }
    if (op === 'all' || op === 'any') {
      predicateWidth(op, [a.w]);
      return expression(`(${op}(notEqual(${a.code},vec${a.w}(0.0)))?1.0:0.0)`, 1);
    }
    if (op === 'not' && a.w > 1)
      return expression(`vec${a.w}(equal(${a.code},vec${a.w}(0.0)))`, a.w);
    if (op === 'and' || op === 'or' || op === 'not') {
      predicateWidth(
        op,
        args.map((x) => x.w),
      );
      const condition =
        op === 'not'
          ? c[0] + '==0.0'
          : c[0] + '!=0.0' + (op === 'and' ? '&&' : '||') + c[1] + '!=0.0';
      return expression('(' + condition + '?1.0:0.0)', 1);
    }
    if (op === 'atan' || op === 'atan2') {
      const w = Math.max(...args.map((x) => x.w));
      return expression('atan(' + args.map((arg) => vector(arg, w)).join(',') + ')', w);
    }
    if (Object.hasOwn(comparisons, op)) {
      const w = predicateWidth(op, [a.w, b.w]);
      if (w > 1) return expression(`vec${w}(${op}(${vector(a, w)},${vector(b, w)}))`, w);
      return expression('(' + a.code + comparisons[op] + b.code + '?1.0:0.0)', 1);
    }
    if (op === 'vec2' || op === 'vec3' || op === 'vec4') {
      const w = Number(op[3]);
      if (!args.length) return expression(op + '(0.0)', w);
      if (args.length === 1) return expression(vector(a, w), w);
      if (args.reduce((sum, x) => sum + x.w, 0) !== w)
        throw TypeError('Invalid ' + op + ' components');
      return expression(op + '(' + c.join(',') + ')', w);
    }
    if (/^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(op)) {
      if (op === 'a' && a.w === 3) return expression('1.0', 1);
      if (a.w === 1 && (op === 'r' || op === 'x')) return a;
      if ([...op].some((x) => Math.max('xyzw'.indexOf(x), 'rgba'.indexOf(x)) >= a.w))
        throw TypeError('Invalid ' + type(a.w) + ' swizzle .' + op);
      return expression('(' + a.code + ').' + op, op.length);
    }
    if (op === 'oneMinus' || op === 'negate')
      return expression('(' + (op === 'negate' ? '-' : '1.0-') + a.code + ')', a.w);
    const w = Math.max(...args.map((x) => x.w));
    if (arith[op]) {
      const term = (x) => (x.w === 1 ? x.code : vector(x, w));
      return expression('(' + term(a) + arith[op] + term(b) + ')', w);
    }
    if (op === 'mix' || op === 'remap' || op === 'remapClamp') {
      let blend = c[2];
      if (op !== 'mix') {
        blend = '((' + c[0] + '-' + c[1] + ')/(' + c[2] + '-' + c[1] + '))';
        if (op === 'remapClamp') blend = 'clamp(' + blend + ',0.0,1.0)';
      }
      const [lo, hi] = op === 'mix' ? args : args.slice(3);
      const count =
        lo.w > 1 && hi.w > 1
          ? Math.min(lo.w, hi.w)
          : Math.max(lo.w, hi.w, op === 'mix' ? args[2].w : a.w);
      return expression(
        'mix(' + vector(lo, count) + ',' + vector(hi, count) + ',' + blend + ')',
        count,
      );
    }
    if (op === 'hue' || op === 'saturation')
      return expression(op + 'Adjust(' + vector(a, 3) + ',' + b.code + ')', 3);
    if (op === 'oscSine') return expression('(0.5-0.5*cos(' + a.code + '*6.28318530718))', a.w);
    if (op === 'bumpMap') {
      this.helpers = bumpHelper;
      const h = vector(a, 1);
      const delta = (axis) => vector(this.emit(n.args[0], axis), 1) + '-' + h;
      return expression(
        'perturb(vWorld,worldNormal,vec2(' +
          delta('dFdx') +
          ',' +
          delta('dFdy') +
          ')*' +
          b.code +
          ')',
        3,
      );
    }
    if (
      [
        'pow',
        'dot',
        'sin',
        'cos',
        'normalize',
        'abs',
        'fract',
        'floor',
        'ceil',
        'sqrt',
        'length',
        'max',
        'min',
        'distance',
        'mod',
        'clamp',
        'smoothstep',
        'step',
      ].includes(op)
    ) {
      if (op === 'pow' && a.w > 1) c[1] = vector(b, a.w);
      if (['max', 'min', 'mod'].includes(op) && b.w > 1) c[0] = vector(a, b.w);
      return expression(
        op + '(' + c.join(',') + ')',
        op === 'dot' || op === 'distance' || op === 'length' ? 1 : w,
      );
    }
    throw TypeError('Unsupported material expression: ' + op);
  }
  code(node, width) {
    return vector(this.emit(node), width);
  }
  field(m, name) {
    return this.bind('field_' + name, type(widthOf(m[name])), {
      get value() {
        return m[name];
      },
    });
  }
}

export function quadShader(node) {
  const c = new Compiler();
  const expr = c.code(node, 4);
  return new ShaderMaterial({
    uniforms: c.uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreen,
    fragmentShader:
      'varying vec2 vUv;\n' +
      c.declarations +
      colorHelpers +
      '\nvoid main(){\n' +
      c.statements +
      'gl_FragColor=' +
      expr +
      ';\n#include <colorspace_fragment>\n}',
  });
}

// The direct lobes follow r188's Blinn-Phong and isotropic GGX models.
// Directions point from the shaded surface to the light, in world space.
const lightFunction = `
const float invPi=0.31830988618;
vec3 directLight(vec3 n,vec3 v,vec3 l,vec3 power,vec3 albedo,vec3 f0,float gloss){
  vec3 h=normalize(l+v);
  float nl=max(dot(n,l),0.0);
  float nh=max(dot(n,h),0.0);
  float vh=max(dot(v,h),0.0);
  vec3 f=mix(f0,vec3(1.0),exp2((-5.55473*vh-6.98316)*vh));
  #ifdef NODE_PHONG
    float spec=0.25*(gloss*0.5+1.0)*pow(nh,gloss);
    vec3 diffuse=albedo;
  #else
    float nv=max(dot(n,v),0.0);
    float a2=gloss*gloss*gloss*gloss;
    float d=(nh*a2-nh)*nh+1.0;
    float g=nl*sqrt(a2+(1.0-a2)*nv*nv)+nv*sqrt(a2+(1.0-a2)*nl*nl);
    float spec=0.5*a2/max(1e-9,d*d*g);
    // A dielectric reflects part of the incident light at its interface.
    float fresnel=0.04+0.96*exp2((-5.55473*vh-6.98316)*vh);
    vec3 diffuse=albedo*(1.0-fresnel);
  #endif
  return power*(nl*invPi)*(diffuse+f*spec);
}`;

function compileMesh(m, lights) {
  const c = new Compiler();
  const phong = m.isMeshPhongMaterial;
  const lit = phong || m.isMeshStandardMaterial;
  const base = m.colorNode ? c.code(m.colorNode, 4) : 'vec4(' + c.field(m, 'color') + ',1.0)';
  let lighting = '';
  const ambient = new Color(0),
    slots = [];
  if (lit) {
    const normal = m.normalNode ? c.code(m.normalNode, 3) : 'worldNormal';
    c.bind('ambientPower', 'vec3', { value: ambient });
    lighting = 'vec3 n=normalize(' + normal + ');\nvec3 v=normalize(cameraPosition-vWorld);\n';
    if (phong)
      lighting +=
        'vec3 albedo=baseColor.rgb;vec3 f0=' +
        c.field(m, 'specular') +
        ';float gloss=max(' +
        c.field(m, 'shininess') +
        ',0.0001);\n';
    else {
      const metal = m.metalnessNode ? c.code(m.metalnessNode, 1) : c.field(m, 'metalness');
      const rough = m.roughnessNode ? c.code(m.roughnessNode, 1) : c.field(m, 'roughness');
      lighting +=
        'float metal=clamp(' +
        metal +
        ',0.0,1.0);vec3 albedo=baseColor.rgb*(1.0-metal);vec3 f0=mix(vec3(0.04),baseColor.rgb,metal);\n' +
        'vec3 dn=max(abs(dFdx(worldNormal)),abs(dFdy(worldNormal)));float gloss=min(max(' +
        rough +
        ',0.0525)+max(max(dn.x,dn.y),dn.z),1.0);\n';
    }
    lighting +=
      'nodeOutput.rgb=ambientPower*invPi*albedo+' +
      c.field(m, 'emissive') +
      '*' +
      c.field(m, 'emissiveIntensity') +
      ';\n';
    for (const l of lights) {
      if (l.isAmbientLight) continue;
      if (!l.isDirectionalLight && !l.isPointLight)
        throw Error('Node materials support ambient, directional and point lights');
      const i = slots.length;
      const slot = { pos: new Vector3(), color: new Color(), attenuation: new Vector3() };
      const pos = c.bind('source' + i, 'vec3', { value: slot.pos });
      const power = c.bind('radiance' + i, 'vec3', { value: slot.color });
      slots.push(slot);
      if (l.isPointLight) {
        const decay = c.bind('decay' + i, 'vec3', { value: slot.attenuation });
        lighting +=
          ' {vec3 d=' +
          pos +
          '-vWorld;float dist=length(d); vec3 att=' +
          decay +
          ';float gain=1.0/max(0.01,pow(dist,att.x));' +
          'if(att.y>0.0)gain*=pow(clamp(1.0-pow(dist/att.y,4.0),0.0,1.0),2.0);' +
          'nodeOutput.rgb+=directLight(n,v,normalize(d),' +
          power +
          '*gain,albedo,f0,gloss);}\n';
      } else
        lighting += 'nodeOutput.rgb+=directLight(n,v,' + pos + ',' + power + ',albedo,f0,gloss);\n';
    }
  }
  const opacity = m.opacityNode ? c.code(m.opacityNode, 1) : c.field(m, 'opacity');
  const alphaTest = c.field(m, 'alphaTest');
  const coverage = m.maskNode && c.emit(m.maskNode);
  if (coverage && coverage.w !== 1) throw TypeError('maskNode requires a scalar condition');
  const mask = coverage?.code;
  const body = c.statements;
  c.statements = '';
  c.outputReady = true;
  const output = m.outputNode ? c.code(m.outputNode, 4) : 'nodeOutput';
  const material = new ShaderMaterial({
    name: 'Tide3D node material',
    uniforms: c.uniforms,
    defines: phong ? { NODE_PHONG: 1 } : {},
    vertexShader: vertex,
    fragmentShader:
      vary +
      '\n' +
      c.declarations +
      c.helpers +
      colorHelpers +
      (lit ? lightFunction : '') +
      `
void main(){
  vec3 worldNormal=normalize(vNormal);
  ${body}
  vec4 baseColor=${base};
  baseColor.rgb*=vTint;
  baseColor.a*=${opacity};
  vec4 nodeOutput=baseColor;
  ${lighting}
  ${c.statements}
  gl_FragColor=${output};
  ${mask ? 'if((' + mask + ')==0.0)discard;' : ''}
  if(gl_FragColor.a<${alphaTest})discard;
  #include <colorspace_fragment>
}`,
  });
  return { material, ambient, slots };
}

const directionTarget = new Vector3();
export function meshShader(cache, m, lights, elapsed) {
  const lighting = m.isMeshBasicMaterial ? [] : lights;
  const signature = lighting.map((l) => l.type).join(',');
  if (!cache.current || signature !== cache.signature) {
    const replacement = compileMesh(m, lighting);
    cache.current?.material.dispose();
    cache.current = replacement;
    cache.signature = signature;
  }
  const { material, ambient, slots } = cache.current;
  if (material.uniforms.nodeTime) material.uniforms.nodeTime.value = elapsed;
  ambient.setRGB(0, 0, 0);
  let i = 0;
  for (const l of lighting) {
    if (l.isAmbientLight) {
      ambient.r += l.color.r * l.intensity;
      ambient.g += l.color.g * l.intensity;
      ambient.b += l.color.b * l.intensity;
    } else {
      const slot = slots[i++];
      slot.pos.setFromMatrixPosition(l.matrixWorld);
      slot.color.copy(l.color).multiplyScalar(l.intensity);
      if (l.isDirectionalLight)
        slot.pos.sub(directionTarget.setFromMatrixPosition(l.target.matrixWorld)).normalize();
      else slot.attenuation.set(l.decay, l.distance, 0);
    }
  }
  for (const key of [
    'transparent',
    'depthTest',
    'depthWrite',
    'depthFunc',
    'side',
    'blending',
    'premultipliedAlpha',
    'colorWrite',
  ])
    material[key] = m[key];
  return material;
}
