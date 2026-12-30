// A scene pass owns no textures. RenderPipeline holds the live targets for
// the currently selected output, so sharing a node cannot alias two renderers.
import {
  HalfFloatType,
  Mesh,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
} from './three.core.js';

class LinearDepth {
  constructor(source, low = 0, high = 1) {
    this.source = source;
    this.low = low;
    this.high = high;
  }
  remapClamp(low, high) {
    if (!Number.isFinite(low) || !Number.isFinite(high) || high === low)
      throw RangeError('Expected distinct finite linear depth bounds');
    return new LinearDepth(this.source, low, high);
  }
}
class PassColor {
  constructor(scene, camera) {
    if (!scene?.isScene || !camera?.isCamera) throw TypeError('Expected a scene and camera');
    this.scene = scene;
    this.camera = camera;
  }
}
export function pass(scene, camera) {
  const color = new PassColor(scene, camera);
  return { getTextureNode: () => color, getLinearDepthNode: () => new LinearDepth(color) };
}

class GaussianBlur {
  constructor(source, direction, sigma) {
    if (!(source instanceof PassColor)) throw TypeError('Expected a scene color node');
    if (!Number.isInteger(sigma) || sigma < 1 || sigma > 12)
      throw RangeError('Gaussian sigma must be 1..12');
    this.source = source;
    this.directionNode = direction;
    this.sigma = sigma;
  }
}
export function gaussianBlur(source, directionNode = null, sigma = 4, options = {}) {
  if (Object.keys(options).length) throw Error('Gaussian blur options are unsupported');
  return new GaussianBlur(source, directionNode, sigma);
}

// r188 uses a radius of 3+2*sigma, with the standard deviation equal to
// radius / 3. Generate a fixed tap program at kernel changes only.
function blurShader(sigma, output) {
  const radius = 3 + sigma * 2,
    weights = [];
  let total = 1;
  for (let i = 1; i < radius; i++) {
    const f = Math.exp((-0.5 * i * i) / (radius / 3) ** 2);
    weights.push(f);
    total += 2 * f;
  }
  return (
    `
varying vec2 vUv;
uniform sampler2D sourceMap;
uniform vec2 axis;
uniform vec2 depthRemap;
void main(){
  vec4 center=texture2D(sourceMap,vUv);
  vec2 stepUV=axis*clamp(center.a*depthRemap.x+depthRemap.y,0.,1.);
  vec3 weighted=center.rgb;
  ` +
    weights
      .map(
        (w, i) =>
          'weighted+=(texture2D(sourceMap,vUv+stepUV*' +
          (i + 1) +
          '.).rgb+texture2D(sourceMap,vUv-stepUV*' +
          (i + 1) +
          '.).rgb)*' +
          w +
          ';',
      )
      .join('\n') +
    'gl_FragColor=vec4(weighted/' +
    total +
    ',' +
    (output ? '1.' : 'center.a') +
    ');\n' +
    (output ? '#include <colorspace_fragment>\n' : '') +
    '}'
  );
}

function fullscreen(geometry, target, fragmentShader) {
  const material = new ShaderMaterial({
    uniforms: {
      sourceMap: { value: target.texture },
      axis: { value: new Vector2() },
      depthRemap: { value: new Vector2() },
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  const scene = new Scene();
  scene.isQuadMesh = true;
  scene.add(mesh);
  return { material, scene };
}
class BlurTargets {
  constructor(sigma, samples) {
    this.sigma = sigma;
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.input = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples });
    this.horizontal = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    this.geometry = new PlaneGeometry(2, 2);
    this.x = fullscreen(this.geometry, this.input, blurShader(sigma, false));
    this.y = fullscreen(this.geometry, this.horizontal, blurShader(sigma, true));
  }
  dispose() {
    this.input.dispose();
    this.horizontal.dispose();
    this.geometry.dispose();
    this.x.material.dispose();
    this.y.material.dispose();
  }
}

export class RenderPipeline {
  #buffers;
  #size = new Vector2();
  constructor(renderer, outputNode = null) {
    this.renderer = renderer;
    this.outputNode = outputNode;
  }
  render() {
    const { renderer, outputNode: node } = this;
    if (node instanceof PassColor) return renderer.render(node.scene, node.camera);
    if (!(node instanceof GaussianBlur))
      throw Error('Expected a scene color or Gaussian blur output');
    if (renderer.toneMapping !== NoToneMapping)
      throw Error('RenderPipeline currently requires NoToneMapping');
    const { source, directionNode: dir, sigma } = node;
    const { scene, camera } = source;
    const depth = dir instanceof LinearDepth;
    if (
      depth &&
      (dir.source !== source ||
        !Number.isFinite(camera.far) ||
        camera.far > 65504 ||
        camera.far <= camera.near)
    )
      throw Error('Expected linear depth from the same pass with a finite FP16 camera range');
    if (!depth && dir != null && !Number.isFinite(dir) && !dir.isVector2)
      throw Error('Unsupported Gaussian blur direction');
    if (!Number.isInteger(sigma) || sigma < 1 || sigma > 12)
      throw RangeError('Gaussian sigma must be 1..12');
    const { x: w, y: h } = renderer.getDrawingBufferSize(this.#size);
    if (!w || !h) return;
    if (this.#buffers?.sigma !== sigma) {
      this.#buffers?.dispose();
      this.#buffers = new BlurTargets(sigma, renderer.samples);
    }
    const b = this.#buffers;
    b.input.setSize(w, h);
    b.horizontal.setSize(w, h);
    b.input.isLinearDepthPass = depth;
    // The opaque HDR pass stores view distance in A. Normalize once using
    // this camera, then preserve that distance through the horizontal pass.
    const scale = depth ? 1 / ((camera.far - camera.near) * (dir.high - dir.low)) : 0;
    const offset = depth ? -camera.near * scale - dir.low / (dir.high - dir.low) : 1;
    for (const p of [b.x, b.y]) p.material.uniforms.depthRemap.value.set(scale, offset);
    const d = depth || dir == null ? 1 : dir;
    b.x.material.uniforms.axis.value.set((d.x ?? d) / w, 0);
    b.y.material.uniforms.axis.value.set(0, (d.y ?? d) / h);
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(b.input);
      renderer.render(scene, camera);
      renderer.setRenderTarget(b.horizontal);
      renderer.render(b.x.scene, b.camera);
      renderer.setRenderTarget(null);
      renderer.render(b.y.scene, b.camera);
    } finally {
      renderer.setRenderTarget(previous);
    }
  }
  dispose() {
    this.#buffers?.dispose();
    this.#buffers = undefined;
  }
}
