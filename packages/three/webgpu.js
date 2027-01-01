// WebGPU and TSL entry points use the same graph objects as the core SDK.
export * from './index.js';
export { WebGLRenderTarget as RenderTarget } from './three.core.js';
import { TideRenderer } from './index.js';
import { Mesh, MeshBasicMaterial, PlaneGeometry, Scene, OrthographicCamera } from './three.core.js';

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
  maxLights = 64;
}
export {
  cameraPosition,
  frontFacing,
  PI,
  TWO_PI,
  atan,
  equal,
  notEqual,
  lessThan,
  greaterThan,
  lessThanEqual,
  greaterThanEqual,
  all,
  any,
  select,
  positionLocal,
  mx_fractal_noise_float,
  mx_fractal_noise_vec3,
  positionWorld,
  normalWorldGeometry,
  time,
  output,
  uv,
  color,
  uniform,
  texture,
  float,
  vec2,
  vec3,
  vec4,
  sin,
  cos,
  abs,
  fract,
  floor,
  ceil,
  sqrt,
  pow2,
  dot,
  length,
  clamp,
  saturate,
  normalize,
  min,
  max,
  mix,
  step,
  smoothstep,
  bumpMap,
  normalMap,
  hue,
  saturation,
  range,
  oscSine,
} from './node-expressions.js';
import { NodeExpression, output } from './node-expressions.js';
import { nodeSurface } from './node-surfaces.js';
import { meshShader, quadShader } from './node-shaders.js';
import { MeshStandardMaterial, MeshPhongMaterial, MeshPhysicalMaterial } from './three.core.js';

// The SDK's native translator owns code generation. No WebGL context or
// runtime injection of three.js shader chunks is required.
export class WebGLNodesHandler {
  isWebGLNodesHandler = true;
}

// Branch joins and unrolled loops share previous values. Visit each once.
function instanceGraph(n, seen = new Set()) {
  if (!n || seen.has(n)) return false;
  seen.add(n);
  return n.op === 'range' || n.args.some((child) => instanceGraph(child, seen));
}
const slots = [
  'positionNode',
  'worldNormalNode',
  'emissiveNode',
  'directGainNode',
  'indirectGainNode',
  'planarReflectionNode',
  'maskNode',
  'maskShadowNode',
  'receivedShadowPositionNode',
  'colorNode',
  'opacityNode',
  'normalNode',
  'roughnessNode',
  'metalnessNode',
  'outputNode',
];
function nodeMaterial(base) {
  class NodeMaterial extends base {
    isNodeMaterial = true;
    nodeFields = {};
    nodeProgram = {};
    constructor(params) {
      super();
      if (params) this.setValues(params);
    }
    get isNodeEffect() {
      if (this.isInstanceNodeMaterial) return false;
      const { colorNode, normalNode, roughnessNode, metalnessNode, outputNode } = this;
      return !!(
        this.positionNode ||
        this.worldNormalNode ||
        this.emissiveNode ||
        this.directGainNode ||
        this.indirectGainNode ||
        this.planarReflectionNode ||
        this.maskNode ||
        this.maskShadowNode ||
        this.receivedShadowPositionNode ||
        outputNode ||
        this.opacityNode ||
        normalNode ||
        roughnessNode ||
        metalnessNode ||
        (colorNode &&
          !(this.isMeshBasicMaterial && colorNode.op === 'texture' && !colorNode.args.length))
      );
    }
    setNode(key, node) {
      if (node != null && !(node instanceof NodeExpression)) throw TypeError('Unsupported ' + key);
      if (
        node != null &&
        ((['normalNode', 'receivedShadowPositionNode'].includes(key) && this.isMeshBasicMaterial) ||
          (key === 'positionNode' && !this.isMeshStandardMaterial && !this.isMeshBasicMaterial) ||
          ([
            'worldNormalNode',
            'emissiveNode',
            'directGainNode',
            'indirectGainNode',
            'planarReflectionNode',
            'metalnessNode',
            'roughnessNode',
          ].includes(key) &&
            !this.isMeshStandardMaterial))
      )
        throw TypeError('Unsupported ' + key + ' for ' + this.type);
      if (this.nodeFields[key] === node) return;
      this.nodeFields[key] = node;
      if (this.isMeshBasicMaterial && key === 'colorNode')
        this.map = node?.op === 'texture' && !node.args.length ? node.value : null;
      this.isInstanceNodeMaterial = Object.values(this.nodeFields).some((field) =>
        instanceGraph(field),
      );
      this.nodeProgram.current?.material.dispose();
      this.nodeProgram.current = undefined;
      this.nodeProgram.surface = undefined;
      this.nodeProgram.fragment = undefined;
      this.needsUpdate = true;
    }
    tideNodeSurface(elapsed, webGLDepth = false) {
      return nodeSurface(this, elapsed, webGLDepth);
    }
    tideNodeShader(lights, elapsed) {
      return meshShader(this.nodeProgram, this, lights, elapsed);
    }
    copy(source) {
      super.copy(source);
      for (const key of slots) this[key] = source[key];
      return this;
    }
    dispose() {
      this.nodeProgram.current?.material.dispose();
      this.nodeProgram.current = undefined;
      this.nodeProgram.surface = undefined;
      this.nodeProgram.fragment = undefined;
      super.dispose();
    }
  }
  for (const key of slots)
    Object.defineProperty(NodeMaterial.prototype, key, {
      get() {
        return this.nodeFields[key] ?? null;
      },
      set(node) {
        this.setNode(key, node);
      },
    });
  return NodeMaterial;
}
export class MeshBasicNodeMaterial extends nodeMaterial(MeshBasicMaterial) {
  isMeshBasicNodeMaterial = true;
}
export class MeshPhongNodeMaterial extends nodeMaterial(MeshPhongMaterial) {
  isMeshPhongNodeMaterial = true;
}
export class MeshStandardNodeMaterial extends nodeMaterial(MeshStandardMaterial) {
  isMeshStandardNodeMaterial = true;
}

export class MeshPhysicalNodeMaterial extends nodeMaterial(MeshPhysicalMaterial) {
  isMeshPhysicalNodeMaterial = true;
}

// Compile the renderer-wide output once. SceneSync binds its view rows to
// each material slot without changing the caller's materials or render state.
export class DirectRenderPipeline {
  isDirectRenderPipeline = true;
  #source;
  constructor(renderer, outputNode = output) {
    if (!renderer?.isWebGPURenderer)
      throw TypeError('DirectRenderPipeline requires WebGPURenderer');
    this.renderer = renderer;
    this.outputNode = outputNode;
  }
  tideNodeSurface(elapsed) {
    if (!(this.outputNode instanceof NodeExpression))
      throw TypeError('Expected an output expression');
    if (this.#source?.outputNode !== this.outputNode)
      this.#source = { nodeProgram: {}, outputNode: this.outputNode };
    const surface = nodeSurface(this.#source, elapsed, false);
    if (!surface) throw TypeError('Unsupported DirectRenderPipeline output program');
    return surface;
  }
  render(scene, camera) {
    const renderer = this.renderer;
    if (renderer.getRenderTarget() || renderer.diagnostics || renderer.shaderPolicy === 'legacy')
      throw Error('DirectRenderPipeline requires the strict canvas renderer');
    if (renderer.tideDirectPipeline) throw Error('Recursive DirectRenderPipeline');
    renderer.tideDirectPipeline = this;
    try {
      renderer.render(scene, camera);
    } finally {
      delete renderer.tideDirectPipeline;
    }
  }
  dispose() {
    this.#source = undefined;
  }
}

export class QuadMesh {
  #camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  #scene = new Scene();
  #mesh = new Mesh(new PlaneGeometry(2, 2), null);
  #compiled;
  #node;
  #epoch;
  constructor(material) {
    this.material = material;
    this.#scene.isQuadMesh = true;
    this.#mesh.frustumCulled = false;
    this.#scene.add(this.#mesh);
  }
  render(renderer) {
    const node = this.material.colorNode;
    if (node !== this.#node) {
      const next = node ? quadShader(node) : null;
      this.#compiled?.dispose();
      this.#compiled = next;
      this.#node = node;
    }
    const clock = this.#compiled?.uniforms.nodeTime;
    if (clock) {
      const now = globalThis.performance?.now() ?? Date.now();
      this.#epoch ??= now;
      clock.value = (now - this.#epoch) / 1000;
    }
    this.#mesh.material = this.#compiled ?? this.material;
    renderer.render(this.#scene, this.#camera);
  }
  dispose() {
    this.#compiled?.dispose();
    this.#mesh.geometry.dispose();
  }
}

export { BundleGroup, MeshToonNodeMaterial } from './node-groups.js';

export { pass, gaussianBlur, RenderPipeline } from './pipeline.js';
export {
  mrt,
  normalView,
  metalness,
  roughness,
  velocity,
  velocityViewZ,
  screenUV,
  sample,
  packNormalToRGB,
  packNormalToOctahedral,
  unpackOctahedralToNormal,
  colorSpaceToWorking,
  builtinIndirectSpecularContext,
  ssr,
  smaa,
  reprojectedBeauty,
} from './screen-space.js';

export { If, Switch, Loop, Break, Continue } from './node-control.js';
export * from './compute-nodes.js';
