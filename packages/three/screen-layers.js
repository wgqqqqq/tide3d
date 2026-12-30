// WebGL blends directly into display-encoded color. WebGPU uses a linear
// HDR attachment and applies the output transform after the last camera.
import {
  Color,
  HalfFloatType,
  Mesh,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector4,
  WebGLRenderTarget,
} from './three.core.js';

export class ScreenLayers {
  targets = [];
  count = 0;
  #programs = new Map();
  #quad = new PlaneGeometry(2, 2);
  #scene = new Scene();
  #rects = [];
  #last;
  #depth;
  #display;
  #ground = new Color();
  #samples;
  constructor(display = false, samples = 4) {
    this.#samples = samples;
    this.#display = display;
  }
  reset() {
    this.count = 0;
    this.#depth = false;
    this.#last = null;
  }
  clearDepth() {
    this.#depth = true;
  }
  next(canvas, camera, scissor, ratio, background) {
    const { width: w, height: h } = canvas;
    const i = this.count;
    if (i === 8) throw RangeError('Tide3D supports eight screen layers');
    const rect = (this.#rects[i] ??= new Vector4());
    if (scissor) rect.copy(scissor).multiplyScalar(ratio).floor();
    else rect.set(0, 0, w, h);
    if (i && !this.#depth && !background) {
      for (let n = 0; n < i; n++) {
        const b = this.#rects[n];
        if (
          rect.x < b.x + b.z &&
          b.x < rect.x + rect.z &&
          rect.y < b.y + b.w &&
          b.y < rect.y + rect.w
        )
          throw Error('Overlapping screen layers require clearDepth()');
      }
    }
    this.#depth = false;
    this.#last = camera;
    const t = (this.targets[i] ??= new WebGLRenderTarget(w, h, {
      type: this.#display ? UnsignedByteType : HalfFloatType,
      samples: this.#samples,
    }));
    t.setSize(w, h);
    this.count++;
    return t;
  }
  resolve(passes, canvas, clear, info) {
    const n = this.count;
    if (!n) return passes.clear(null, canvas, clear);
    this.#ground.copy(clear);
    if (this.#display) this.#ground.convertLinearToSRGB();
    let mesh = this.#programs.get(n);
    if (!mesh) {
      const uniforms = { ground: { value: this.#ground } };
      let head = 'varying vec2 vUv; uniform vec3 ground;\n';
      let body = 'void main(){vec3 c=ground;\n';
      for (let i = 0; i < n; i++) {
        const tex = 'layer' + i,
          clip = 'bounds' + i;
        uniforms[tex] = { value: this.targets[i].texture };
        uniforms[clip] = { value: this.#rects[i] };
        head += 'uniform vec4 ' + clip + '; uniform sampler2D ' + tex + ';\n';
        // Linear HDR targets may accumulate alpha above one under additive
        // blending. Never subtract the previous camera from such a layer.
        body +=
          ' { vec4 r=' +
          clip +
          '; vec2 d=gl_FragCoord.xy-r.xy;vec4 p=texture2D(' +
          tex +
          ',vUv);' +
          'if(all(greaterThanEqual(d,vec2(0.0))) && all(lessThan(d,r.zw)))c=p.rgb+(1.0-clamp(p.a,0.0,1.0))*c;}\n';
      }
      const material = new ShaderMaterial({
        uniforms,
        depthTest: false,
        depthWrite: false,
        vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader:
          head +
          body +
          'gl_FragColor=vec4(c,1.0);\n' +
          (this.#display ? '' : '#include <colorspace_fragment>\n') +
          '}',
      });
      mesh = new Mesh(this.#quad, material);
      mesh.frustumCulled = false;
      mesh.layers.enableAll();
      this.#programs.set(n, mesh);
    }
    this.#scene.clear().add(mesh);
    passes.draw(null, this.#scene, this.#last, canvas, clear, info);
  }
  dispose() {
    for (const target of this.targets) target.dispose();
    for (const mesh of this.#programs.values()) mesh.material.dispose();
    this.#quad.dispose();
  }
}
