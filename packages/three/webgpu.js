// A deliberately small texture/color expression path. Unsupported graphs
// fail during assignment rather than silently rendering the base color.
export * from './index.js';
export { WebGLRenderTarget as RenderTarget } from './three.core.js';
import { TideRenderer } from './index.js';
import {
  Mesh,
  MeshBasicMaterial,
  ShaderMaterial,
  PlaneGeometry,
  Scene,
  OrthographicCamera,
} from './three.core.js';

export class WebGPURenderer extends TideRenderer {
  isWebGPURenderer = true;
  async init() {
    await this.ready;
  }
}
// SceneSync already supplies a dynamic local-light array. It is bounded;
// unlike a TSL graph this option never generates per-light shader variants.
export class DynamicLighting {
  isDynamicLighting = true;
  maxLights = 8;
}
class ColorExpression {
  constructor(op, input, value) {
    this.op = op;
    this.input = input;
    this.value = value;
  }
  get rgb() {
    return new ColorExpression('rgb', this);
  }
  get x() {
    return new ColorExpression('x', this);
  }
  get y() {
    return new ColorExpression('y', this);
  }
  oneMinus() {
    return new ColorExpression('oneMinus', this);
  }
  toInspector(name) {
    this.name = name;
    return this;
  }
}
export function uniform(value) {
  if (!Number.isFinite(value) && !value?.isVector2)
    throw Error('Expected a float or Vector2 uniform');
  return new ColorExpression('uniform', null, value);
}
export function texture(map) {
  if (!map?.isTexture) throw Error('Expected a 2D texture');
  return new ColorExpression('texture', null, map);
}
export const hue = (color, angle = 1) => new ColorExpression('hue', color, angle);
export const saturation = (color, amount = 1) => new ColorExpression('saturation', color, amount);

export class MeshBasicNodeMaterial extends MeshBasicMaterial {
  #color;
  set colorNode(node) {
    if (node != null && !(node instanceof ColorExpression)) throw Error('Unsupported colorNode');
    this.#color = node;
    this.map = node?.op === 'texture' ? node.value : null;
    // Nontrivial expressions are compiled by QuadMesh. Never substitute
    // a flat white mesh when they are used outside that path.
    this.isNodeEffect = !!node && node.op !== 'texture';
    this.needsUpdate = true;
  }
  get colorNode() {
    return this.#color;
  }
}
function shader(node) {
  const uniforms = {};
  let declarations = 'varying vec2 vUv;\n';
  function emit(n) {
    if (Number.isFinite(n)) n = uniform(n);
    if (!(n instanceof ColorExpression)) throw Error('Unsupported texture expression');
    const key = 'arg' + Object.keys(uniforms).length;
    switch (n.op) {
      case 'texture':
      case 'uniform': {
        const kind = n.op === 'texture' ? 'sampler2D' : n.value?.isVector2 ? 'vec2' : 'float';
        declarations += 'uniform ' + kind + ' ' + key + ';\n';
        uniforms[key] = n;
        return n.op === 'texture' ? 'texture2D(' + key + ',vUv).rgb' : key;
      }
      case 'rgb':
        return emit(n.input) + '.rgb';
      case 'x':
      case 'y':
        return emit(n.input) + '.' + n.op;
      case 'oneMinus':
        return '(1.0-' + emit(n.input) + ')';
      case 'saturation':
      case 'hue':
        return n.op + 'Adjust(' + emit(n.input) + ',' + emit(n.value) + ')';
      default:
        throw Error('Unsupported texture operation');
    }
  }
  const expr = emit(node);
  return new ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:
      declarations +
      `
vec3 saturationAdjust(vec3 c,float amount){
  return max(vec3(0.),mix(vec3(dot(c,vec3(0.2126,0.7152,0.0722))),c,amount));
}
vec3 hueAdjust(vec3 c,float a){
  vec3 k=vec3(0.57735);
  return max(vec3(0.), c*cos(a)+cross(k,c)*sin(a)+k*dot(k,c)*(1.-cos(a)));
}
void main(){
  gl_FragColor=vec4(${expr},1.);
  #include <colorspace_fragment>
}`,
  });
}
export class QuadMesh {
  #camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  #scene = new Scene();
  #mesh = new Mesh(new PlaneGeometry(2, 2), null);
  #compiled;
  #node;
  constructor(material) {
    this.material = material;
    this.#scene.isQuadMesh = true;
    this.#mesh.frustumCulled = false;
    this.#scene.add(this.#mesh);
  }
  render(renderer) {
    const node = this.material.colorNode;
    if (node !== this.#node) {
      const next = node ? shader(node) : null;
      this.#compiled?.dispose();
      this.#compiled = next;
      this.#node = node;
    }
    this.#mesh.material = this.#compiled ?? this.material;
    renderer.render(this.#scene, this.#camera);
  }
  dispose() {
    this.#compiled?.dispose();
    this.#mesh.geometry.dispose();
  }
}
