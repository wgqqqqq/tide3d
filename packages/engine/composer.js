import {
  HalfFloatType,
  NearestFilter,
  UniformsUtils,
  OrthographicCamera,
  PlaneGeometry,
  WebGLRenderTarget,
  Vector2,
  Vector3,
} from '@tide3d/three';
import { ColorGrade, PlanarReflection, fullscreen, displayExposure } from './effects.js';
import { displayTransform } from './bloom-glsl.js';
export { GTAOPass } from './gtao.js';
import { CameraEffect, CameraVelocity, FilmPass, TemporalAAPass, VolumetricFog } from './cinematic.js';
export { AutoExposurePass, CameraLayerPass, DirectionalDepth, DynamicResolution, FilmPass,
  FrameHistory, HDRPyramid, LocalProbePass, ReflectionProbe, MotionBlurPass, TemporalAAPass, VolumetricFog } from './cinematic.js';

// Retain the linear scene through all five scales and transform to display once.
// The lightweight engine Bloom option remains a separate single-scale filter.
const kernels = [6, 10, 14, 18, 22];
const highlight = `
uniform float threshold;
void main(){
  vec3 c=clamp(texture2D(imageMap,vUv).rgb,0.,65504.);
  float y=dot(c,vec3(0.2126,0.7152,0.0722));
  gl_FragColor=vec4(c*smoothstep(threshold,threshold+0.01,y),1.0);
}`;
// r188 integrates a finite Gaussian, with no weight renormalization.
// For even kernels the last offset has only one tap. Combining the
// neighbours into a bilinear sample preserves the half-resolution footprint.
const gaussian = `
uniform vec2 axis;
uniform float radius;
void main(){
  float sigma=radius/3.;
  vec3 sum=texture2D(imageMap,vUv).rgb;
  for(int i=1;i<22;i+=2){
    float x=float(i);
    if(x>=radius)break;
    vec2 d=vec2(x,x+1.)/sigma;
    vec2 weight=exp(-.5*d*d);
    if(x+1.>=radius)weight.y=0.;
    float pair=weight.x+weight.y;
    vec2 offset=axis*(x+weight.y/pair);
    sum+=(texture2D(imageMap,vUv+offset).rgb+texture2D(imageMap,vUv-offset).rgb)*pair;
  }
  gl_FragColor=vec4(min(sum*(0.39894/sigma),vec3(65504.)),1.);
}`;
const combine =
  kernels.map((_, i) => 'uniform sampler2D mip' + i + ';uniform vec3 gain' + i + ';').join('\n') +
  'void main(){vec3 result=vec3(0.);' +
  kernels.map((_, i) => 'result+=gain' + i + '*texture2D(mip' + i + ',vUv).rgb;').join('\n') +
  'result=clamp(result,0.,65504.);gl_FragColor=vec4(result,max(result.r,max(result.g,result.b)));}';
const resolve =
  displayTransform +
  `
uniform float encodeOutput;
uniform sampler2D glow;
void main(){
  vec4 c=clamp(texture2D(imageMap,vUv)+texture2D(glow,vUv),0.,65504.);
  gl_FragColor=vec4(encodeOutput>0.5?toDisplay(c.rgb):c.rgb,c.a);
}`;

class BloomPyramid {
  display = { value: 0 };
  geometry = new PlaneGeometry(2, 2);
  targets = [];
  passes = [];
  threshold = { value: 0 };
  exposure = { value: 0 };
  constructor() {
    const target = (depthBuffer = false) => {
      const t = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer });
      this.targets.push(t);
      return t;
    };
    const pass = (input, params, shader) => {
      const p = fullscreen(
        this.geometry,
        { imageMap: { value: input.texture }, ...params },
        shader,
        true,
      );
      this.passes.push(p);
      return p.scene;
    };

    this.bright = target();
    this.extract = pass(this.bright, { threshold: this.threshold }, highlight);
    const uniforms = {};
    let input = this.bright;
    this.levels = kernels.map((radius, i) => {
      const h = target(),
        v = target(),
        dx = new Vector2(),
        dy = new Vector2();
      const horizontal = pass(input, { axis: { value: dx }, radius: { value: radius } }, gaussian);
      const vertical = pass(h, { axis: { value: dy }, radius: { value: radius } }, gaussian);
      const gain = { value: new Vector3() };
      uniforms['mip' + i] = { value: v.texture };
      uniforms['gain' + i] = gain;
      input = v;
      return { h, v, horizontal, vertical, dx, dy, gain };
    });
    // The horizontal output is dead after its vertical pass. Reuse it
    // for the half-size sum, then upsample once into the full-size scene.
    this.mix = pass(this.bright, uniforms, combine);
    this.resolve = pass(
      this.bright,
      {
        encodeOutput: this.display,
        displayExposure: this.exposure,
        glow: { value: this.levels[0].h.texture },
      },
      resolve,
    );
  }
  render(renderer, input, camera, glow, destination, display) {
    let { width: w, height: h } = input;
    for (const scene of [this.extract, this.resolve])
      scene.children[0].material.uniforms.imageMap.value = input.texture;
    this.display.value = display ? 1 : 0;
    this.exposure.value = displayExposure(renderer);
    this.threshold.value = glow.threshold;
    const draw = (target, s) => {
      renderer.setRenderTarget(target);
      renderer.render(s, camera);
    };

    for (const [i, l] of this.levels.entries()) {
      w = Math.ceil(w / 2);
      h = Math.ceil(h / 2);
      if (i === 0) {
        this.bright.setSize(w, h);
        draw(this.bright, this.extract);
      }
      l.h.setSize(w, h);
      l.v.setSize(w, h);
      l.dx.set(1 / w, 0);
      l.dy.set(0, 1 / h);
      // r188 defines bloom strength relative to a 3x composite gain.
      const tint = glow.bloomTintColors[i];
      if (!tint?.isVector3 || ![tint.x, tint.y, tint.z].every((x) => Number.isFinite(x) && x >= 0))
        throw TypeError('Expected five finite, nonnegative Vector3 bloom tints');
      const gain =
        3 * glow.strength * ((1 - 0.2 * i) * (1 - glow.radius) + (0.2 + 0.2 * i) * glow.radius);
      l.gain.value.copy(tint).multiplyScalar(gain);
      draw(l.h, l.horizontal);
      draw(l.v, l.vertical);
    }
    draw(this.levels[0].h, this.mix);
    draw(destination, this.resolve);
  }
  dispose() {
    for (const t of this.targets) t.dispose();
    for (const p of this.passes) p.mesh.material.dispose();
    this.geometry.dispose();
  }
}

export class RenderPass {
  planarReflection = null;
  enabled = true;
  #pipeline = null;
  get pipeline() {
    return this.#pipeline;
  }
  set pipeline(value) {
    if (value === this.#pipeline) return;
    if (value !== null && (typeof value?.renderSSRToTarget !== 'function' ||
        typeof value.resetHistory !== 'function'))
      throw TypeError('Expected an SSR RenderPipeline or null');
    this.#pipeline?.resetHistory();
    this.#pipeline = value;
  }
  constructor(scene, camera, overrideMaterial = null, clearColor = null, clearAlpha = null) {
    if (overrideMaterial || clearColor != null || clearAlpha != null)
      throw Error('RenderPass overrides are unsupported');
    this.scene = scene;
    this.camera = camera;
  }
  dispose() {}
}
export class UnrealBloomPass {
  enabled = true;
  constructor(resolution, strength = 1, radius = 0, threshold = 0) {
    this.resolution = resolution?.clone() ?? new Vector2(256, 256);
    this.bloomTintColors = kernels.map(() => new Vector3(1, 1, 1));
    this.strength = strength;
    this.radius = radius;
    this.threshold = threshold;
  }
  setSize(w, h) {
    this.resolution?.set(w, h);
  }
  dispose() {}
}

export class ShaderPass {
  enabled = true;
  constructor(shader, textureID = 'tDiffuse') {
    if (!shader?.uniforms?.[textureID] || shader.uniforms.tDepth ||
        textureID === 'tViewDepth' || textureID === 'tNormalMaterial' || textureID === 'tVelocity')
      throw Error('Expected a color ShaderPass with an input sampler and no depth input');
    this.textureID = textureID;
    this.uniforms = shader.isShaderMaterial
      ? shader.uniforms
      : UniformsUtils.clone(shader.uniforms);
    const { mesh, scene } = fullscreen(new PlaneGeometry(2, 2), this.uniforms, '');
    this.scene = scene;
    this.mesh = mesh;
    if (shader.isShaderMaterial) {
      mesh.material.dispose();
      mesh.material = shader;
    } else {
      const m = mesh.material;
      m.defines = { ...shader.defines };
      if (shader.vertexShader) m.vertexShader = shader.vertexShader;
      // ShaderPass provides the r188 luminance helper below. Strip the
      // common include here, leaving unresolved symbols to the compiler.
      const src = shader.fragmentShader.replace(/^[ \t]*#include\s+<common>\s*$/gm, '');
      const needsLuma = /\bluminance\s*\(/.test(src) && !/\bfloat\s+luminance\s*\(/.test(src);
      const encode =
        /\bsRGBTransferOETF\s*\(/.test(src) && !/\bvec4\s+sRGBTransferOETF\s*\(/.test(src);
      m.fragmentShader =
        (encode
          ? `vec4 sRGBTransferOETF(vec4 c) {
          vec3 hi = 1.055 * pow(max(c.rgb,vec3(0.)),vec3(0.41666)) - 0.055;
          return vec4(mix(hi,12.92*c.rgb,lessThanEqual(c.rgb,vec3(.0031308))),c.a);
        }
        `
          : '') +
        (needsLuma ? 'float luminance(vec3 c){return dot(c,vec3(0.2126,0.7152,0.0722));}\n' : '') +
        src;
    }
    this.material = mesh.material;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

// Directional edge resolve in display space with a short tap pattern.
// Preserve alpha across transparent overlays.
export class FXAAPass extends ShaderPass {
  constructor() {
    super({
      uniforms: { tDiffuse: { value: null }, resolution: { value: new Vector2() } },
      fragmentShader: `
varying vec2 vUv;
uniform sampler2D tDiffuse;
uniform vec2 resolution;
float lumaAt(vec2 p){return dot(texture2D(tDiffuse,p).rgb,vec3(0.299,0.587,0.114));}
void main(){
  vec4 c=texture2D(tDiffuse,vUv);
  float nw=lumaAt(vUv-resolution), se=lumaAt(vUv+resolution);
  float ne=lumaAt(vUv+vec2(resolution.x,-resolution.y));
  float sw=lumaAt(vUv+vec2(-resolution.x,resolution.y));
  float lo=min(min(nw,ne),min(sw,se)),hi=max(max(nw,ne),max(sw,se));
  vec2 d=vec2(sw+se-nw-ne,nw+sw-ne-se);
  float bias=max((nw+ne+sw+se)*0.03125,0.0078125);
  d=clamp(d/(min(abs(d.x),abs(d.y))+bias),vec2(-8.),vec2(8.))*resolution;
  vec3 a=(texture2D(tDiffuse,vUv+d/6.).rgb+texture2D(tDiffuse,vUv-d/6.).rgb)*0.5;
  vec3 b=0.5*a+0.25*(texture2D(tDiffuse,vUv+0.5*d).rgb+texture2D(tDiffuse,vUv-0.5*d).rgb);
  float y=dot(b,vec3(0.299,0.587,0.114));
  gl_FragColor=vec4(hi-lo<max(0.03125,hi*0.125)?c.rgb:(y<lo||y>hi?a:b),c.a);
}`,
    });
  }
  setSize(w, h) {
    this.uniforms.resolution.value.set(1 / w, 1 / h);
  }
}
export class OutputPass extends ShaderPass {
  constructor() {
    super({
      uniforms: { tDiffuse: { value: null }, displayExposure: { value: -1 } },
      fragmentShader:
        displayTransform +
        `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main(){vec4 c=texture2D(tDiffuse,vUv);gl_FragColor=vec4(toDisplay(c.rgb),c.a);}`,
    });
  }
}

// Four concentric rings, with the inner ones using alternate taps.
const bokehTaps = () => {
  const taps = [];
  for (const [radius, start, stride] of [
    [1, 0, 1],
    [0.9, 1, 2],
    [0.7, 0, 2],
    [0.4, 0, 2],
  ]) {
    for (let i = start; i < 16; i += stride) {
      const angle = (i * Math.PI) / 8;
      const offset = (v) => ((radius * Math.round(40 * v)) / 100).toFixed(4);
      taps.push(
        'sum+=texture2D(tColor,vUv+stepUV*vec2(' +
          offset(Math.cos(angle)) +
          ',' +
          offset(Math.sin(angle)) +
          ')).rgb;',
      );
    }
  }
  return taps.join('\n');
};
export class BokehPass extends ShaderPass {
  constructor(scene, camera, { focus = 1, aperture = 0.025, maxblur = 1 } = {}) {
    super(
      {
        uniforms: {
          tColor: { value: null },
          tViewDepth: { value: null },
          focus: { value: focus },
          aperture: { value: aperture },
          maxblur: { value: maxblur },
          aspect: { value: camera.aspect },
        },
        fragmentShader: `varying vec2 vUv;
      uniform sampler2D tColor;
      uniform sampler2D tViewDepth;
      uniform float focus;
      uniform float aperture;
      uniform float maxblur;
      uniform float aspect;
      void main(){
        vec4 src=texture2D(tColor,vUv);
        float z=texture2D(tViewDepth,vUv).a;
        vec2 stepUV=vec2(1.,aspect)*clamp((focus-z)*aperture,-maxblur,maxblur);
        vec3 sum=src.rgb;
        ${bokehTaps()}
        gl_FragColor=vec4(sum/41.,1.);
      }`,
      },
      'tColor',
    );
    this.sourceScene = scene;
    this.camera = camera;
  }
  prepare(world, target) {
    if (
      this.sourceScene !== world.scene ||
      this.camera !== world.camera ||
      !this.camera?.isPerspectiveCamera ||
      !Number.isFinite(this.camera.far) ||
      this.camera.far > 65504 ||
      target.texture.type !== HalfFloatType
    )
      throw Error(
        'BokehPass requires the same perspective camera, finite FP16 range and a half-float target',
      );
    this.uniforms.aspect.value = this.camera.aspect;
    for (const k of ['focus', 'aperture', 'maxblur', 'aspect']) {
      const v = this.uniforms[k].value;
      if (!Number.isFinite(v) || v < 0)
        throw RangeError('BokehPass expected a finite nonnegative ' + k);
    }
  }
}

// Keep the previous linear frame alive even when the composer reuses both
// of its scratch targets. Never read a target while writing to it.
export class AfterimagePass extends ShaderPass {
  #history;
  #write = 0;
  #valid = false;
  #owner;
  #copy = new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    fragmentShader:
      'uniform sampler2D tDiffuse; varying vec2 vUv;void main(){gl_FragColor=texture2D(tDiffuse,vUv);}',
  });
  constructor(damp = 0.96) {
    super(
      {
        uniforms: { tOld: { value: null }, tNew: { value: null }, damp: { value: damp } },
        fragmentShader: `uniform sampler2D tOld;
        uniform sampler2D tNew;
        uniform float damp;
        varying vec2 vUv;
        void main(){
          vec4 previous=texture2D(tOld,vUv);
          vec4 incoming=texture2D(tNew,vUv);
          vec4 keep=max(sign(previous-vec4(0.1)),vec4(0.));
          gl_FragColor=max(incoming,previous*keep*damp);
        }`,
      },
      'tNew',
    );
    this.damp = damp;
  }
  get damp() {
    return this.uniforms.damp.value;
  }
  set damp(value) {
    if (!Number.isFinite(value) || value < 0 || value > 1)
      throw RangeError('Expected afterimage damping in [0,1]');
    this.uniforms.damp.value = value;
  }
  reset() {
    this.#valid = false;
  }
  setSize(w, h) {
    if (!this.#history || (this.#history[0].width === w && this.#history[0].height === h)) return;
    this.reset();
    for (const t of this.#history) t.setSize(w, h);
  }
  render(renderer, writeBuffer, readBuffer, camera) {
    if (this.#owner && this.#owner !== renderer) this.disposeHistory();
    this.#owner = renderer;
    this.#history ??= Array.from(
      { length: 2 },
      () =>
        new WebGLRenderTarget(readBuffer.width, readBuffer.height, {
          type: HalfFloatType,
          depthBuffer: false,
        }),
    );
    this.setSize(readBuffer.width, readBuffer.height);
    const next = this.#history[this.#write];
    this.uniforms.tNew.value = readBuffer.texture;
    // On the first frame max(current, damp * current) is current.
    this.uniforms.tOld.value = this.#valid
      ? this.#history[1 - this.#write].texture
      : readBuffer.texture;
    renderer.setRenderTarget(next);
    renderer.render(this.scene, camera);
    this.#copy.uniforms.tDiffuse.value = next.texture;
    renderer.setRenderTarget(writeBuffer);
    renderer.render(this.#copy.scene, camera);
    this.#write = 1 - this.#write;
    this.#valid = true;
  }
  disposeHistory() {
    this.reset();
    for (const t of this.#history ?? []) t.dispose();
    this.#history = this.#owner = undefined;
    this.uniforms.tOld.value = this.uniforms.tNew.value = this.#copy.uniforms.tDiffuse.value = null;
  }
  dispose() {
    this.disposeHistory();
    this.#copy.dispose();
    super.dispose();
  }
}

// These attachments outlive ping-pong color writes, but are valid for
// just one camera frame. SSR supplies both from its own surface passes.
function cameraTarget(layout) {
  const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
  target.texture.minFilter = target.texture.magFilter = NearestFilter;
  target.tideCameraOutput = layout;
  target.opaqueOnly = true;
  return target;
}

const renderPasses = Symbol.for('tide3d.renderPasses');
const linearEffect = (p) => p instanceof PlanarReflection || p instanceof ColorGrade;

export class EffectComposer {
  passes = [];
  renderToScreen = true;
  #bloom;
  #dims = new Vector2();
  #auto;
  #size = new Vector2();
  #camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  #buffers;
  #depth;
  #surface;
  #velocity;
  #last;
  #delta = 1 / 60;
  dynamicResolution = null;
  motionFallback = false;
  resetHistory() {
    this.#resetCameraHistory();
    for (const p of this.passes) if (p instanceof AfterimagePass) p.reset();
  }
  #resetCameraHistory() {
    this.#last = undefined;
    this.#velocity?.reset();
    for (const p of this.passes) {
      if (p instanceof RenderPass) p.pipeline?.resetHistory();
      if (p instanceof CameraEffect) p.reset();
    }
  }
  #group = { render: () => this.#compose() };
  constructor(renderer, target) {
    this.renderer = renderer;
    this.#auto = !target;
    if (
      target &&
      (!target.isWebGLRenderTarget || target.textures.length !== 1 || target.stencilBuffer)
    )
      throw Error('Expected one RGBA composer target');
    const buffer = () =>
      new WebGLRenderTarget(target?.width ?? 1, target?.height ?? 1, {
        type: target?.texture.type ?? HalfFloatType,
        samples: target?.samples ?? 0,
      });
    // Sampled camera data uses explicit FP16 layouts, never a DepthTexture.
    this.#buffers = [target && !target.depthTexture ? target : buffer(), buffer()];
    this.readBuffer = this.#buffers[0];
    this.writeBuffer = this.#buffers[1];
    if (target) this.#dims.set(target.width, target.height);
  }
  addPass(pass) {
    this.insertPass(pass, this.passes.length);
  }
  insertPass(pass, index) {
    if (
      !(
        pass instanceof RenderPass ||
        pass instanceof UnrealBloomPass ||
        pass instanceof ShaderPass ||
        pass.isGTAOPass ||
        pass instanceof CameraEffect ||
        linearEffect(pass)
      )
    )
      throw Error('Unsupported composer pass');
    this.passes.splice(index, 0, pass);
    if (this.#dims.x) pass.setSize?.(this.#dims.x, this.#dims.y);
  }
  removePass(pass) {
    const i = this.passes.indexOf(pass);
    if (i >= 0) this.passes.splice(i, 1);
  }
  setSize(w, h) {
    if (![w, h].every((v) => Number.isFinite(v) && v > 0))
      throw RangeError('Expected positive composer dimensions');
    this.#auto = false;
    const ratio = this.renderer.getPixelRatio?.() ?? 1;
    this.#resize(Math.max(1, Math.floor(w * ratio)), Math.max(1, Math.floor(h * ratio)));
  }
  #resize(w, h) {
    this.#dims.set(w, h);
    for (const target of this.#buffers) target.setSize(w, h);
    for (const p of this.passes) p.setSize?.(w, h);
  }
  render(delta) {
    if (delta !== undefined && (!Number.isFinite(delta) || delta < 0))
      throw RangeError('Invalid frame delta');
    this.#delta = delta ?? 1 / 60;
    if (this.#auto && this.dynamicResolution && delta !== undefined)
      this.dynamicResolution.sample(delta * 1000);
    try {
      if (this.renderer[renderPasses]) return this.renderer[renderPasses](this.#group);
      return this.#compose();
    } catch (error) {
      // A failed downstream draw or submit must not become the next SSR history.
      this.resetHistory();
      throw error;
    }
  }
  #capture(target, world, depth, surface, packed, velocity) {
    const { renderer } = this;
    const { scene, camera, pipeline } = world;
    if (pipeline) {
      if (pipeline.renderer !== renderer)
        throw Error('SSR and EffectComposer must use the same renderer');
      const mirror = world.planarReflection?.capture(
        renderer,
        scene,
        camera,
        target.width,
        target.height,
      );
      const attachments = pipeline.renderSSRToTarget(target, scene, camera, { mirror, velocity });
      if (!velocity) return attachments;
      return { ...attachments, ...attachments.motion };
    }
    const draw = (buffer) => {
      if (buffer !== target) buffer.setSize(target.width, target.height);
      renderer.setRenderTarget(buffer);
      renderer.render(scene, camera);
      return buffer.texture;
    };
    const data = {};
    if (surface) data.normalMaterial = draw((this.#surface ??= cameraTarget('normal-material')));
    if (depth && !packed) {
      const t = (this.#depth ??= cameraTarget('reflectance-depth'));
      if (velocity && renderer.createMotionTracker) {
        t.setSize(target.width, target.height);
        Object.assign(data, this.#velocity.capture(renderer, world, t));
        data.depth = t.texture;
      } else data.depth = draw(t);
    }
    const mirror = world.planarReflection?.capture(
      renderer,
      scene,
      camera,
      target.width,
      target.height,
    );
    const key = Symbol.for('tide3d.planarReflection');
    if (mirror) target[key] = mirror;
    try {
      draw(target);
    } finally {
      if (mirror) delete target[key];
    }
    if (packed) data.depth = target.texture;
    return data;
  }
  #compose() {
    const renderer = this.renderer;
    const [world, ...passes] = this.passes.filter((p) => p.enabled);
    const outputs = passes.filter((p) => p instanceof OutputPass).length;
    if (
      !(world instanceof RenderPass) ||
      passes.some((p) => p instanceof RenderPass) ||
      outputs > 1 ||
      (this.renderToScreen &&
        !outputs &&
        (!(passes.at(-1) instanceof ShaderPass) || passes.at(-1) instanceof BokehPass))
    )
      throw Error('Expected a leading RenderPass and a final display shader or OutputPass');
    const display = passes.findIndex((p) => p instanceof OutputPass || p instanceof FXAAPass);
    if (
      display >= 0 &&
      passes
        .slice(display + 1)
        .some(
          (p) =>
            p instanceof UnrealBloomPass ||
            linearEffect(p) ||
            p instanceof BokehPass ||
            p.isGTAOPass ||
            p instanceof CameraEffect,
        )
    )
      throw Error(
        'Bloom, reflection, grading, GTAO and Bokeh require linear color before OutputPass or FXAA',
      );
    const film = passes.findIndex((p) => p instanceof FilmPass);
    if (film >= 0 && passes[film + 1] && !(passes[film + 1] instanceof OutputPass))
      throw Error('FilmPass must directly precede OutputPass');
    if (this.#auto) {
      let { x, y } = renderer.getDrawingBufferSize(this.#size);
      if (x && y && this.dynamicResolution) {
        x = Math.max(1, Math.round(x * this.dynamicResolution.scale));
        y = Math.max(1, Math.round(y * this.dynamicResolution.scale));
      }
      if (!x || !y) {
        this.resetHistory();
        return;
      }
      if (x !== this.#dims.x || y !== this.#dims.y) this.#resize(x, y);
    }
    const prior = renderer.getRenderTarget();
    const target = this.#buffers[0];
    const savedOutput = target.tideCameraOutput;
    // Only null uniforms opt in. Caller-owned textures remain bound even on failure.
    const identity = [
      renderer,
      world.scene,
      world.camera,
      world.pipeline,
      world.planarReflection,
      world.planarReflection?.enabled,
      target.width,
      target.height,
      ...passes,
    ];
    if (
      !this.#last ||
      identity.length !== this.#last.length ||
      identity.some((x, i) => x !== this.#last[i])
    ) {
      if (this.#last) this.#resetCameraHistory();
      else for (const p of passes) if (p instanceof CameraEffect) p.reset();
      this.#last = identity;
    }
    const wantsVelocity = (p) => p.needsVelocity || p.uniforms?.tVelocity?.value === null;
    const velocity = passes.some(wantsVelocity);
    if (velocity) this.#velocity ??= new CameraVelocity();
    const needsDepth = (p) =>
      p.isGTAOPass || p.needsDepth || wantsVelocity(p) || p.uniforms?.tViewDepth?.value === null;
    const depth = passes.some(needsDepth);
    const surface = passes.some(
      (p) => p.isGTAOPass || p.needsSurface || p.uniforms?.tNormalMaterial?.value === null,
    );
    // The first opaque effect can borrow alpha for one draw. With other depth consumers,
    // keep the independent layout even if a consumer is temporarily disabled.
    const packed =
      !world.pipeline &&
      (passes[0] instanceof BokehPass || (passes[0] instanceof VolumetricFog && passes[0].packDepth)) &&
      this.passes.filter(needsDepth).length === 1;
    if (surface || depth) {
      const { camera } = world;
      if (
        !camera.isPerspectiveCamera ||
        !(camera.near > 0 && camera.far > camera.near) ||
        camera.far > 65504 ||
        target.texture.type !== HalfFloatType
      )
        throw Error(
          'Camera inputs require a perspective camera with finite FP16 range and a half-float target',
        );
      if (renderer.isWebGLRenderer && !renderer.isTideRenderer)
        throw Error('Camera inputs require a Tide3D renderer');
      for (const p of passes) if (p instanceof BokehPass || p.isGTAOPass) p.prepare(world, target);
    }
    const aa = passes.filter((p) => p instanceof TemporalAAPass);
    if (aa.length > 1) throw Error('Expected at most one TemporalAAPass');
    const restore = aa[0]?.jitter(world.camera, target.width, target.height);
    try {
      [this.readBuffer, this.writeBuffer] = this.#buffers;
      target.tideCameraOutput = packed ? 'color-depth' : undefined;
      const data = this.#capture(target, world, depth, surface, packed, velocity);
      const frame = {
        renderer,
        screen: this.#camera,
        scene: world.scene,
        camera: world.camera,
        width: target.width,
        height: target.height,
        delta: this.#delta,
        ...data,
      };
      this.motionFallback = velocity && !!data.unsupported;
      if (velocity) frame.velocity = this.#velocity.render(frame, data);
      target.tideCameraOutput = undefined;
      for (let i = 0; i < passes.length; i++) {
        const pass = passes[i];
        const fused = pass instanceof UnrealBloomPass && passes[i + 1] instanceof OutputPass;
        if (fused) i++;
        const dest = this.renderToScreen && i === passes.length - 1 ? null : this.writeBuffer;
        if (pass instanceof CameraEffect) {
          pass.render(frame, this.readBuffer, dest);
        } else if (pass.isGTAOPass) {
          pass.render(renderer, dest, this.readBuffer, this.#camera, data);
        } else if (linearEffect(pass)) {
          renderer.setRenderTarget(dest);
          if (pass.render(renderer, world.scene, world.camera, this.readBuffer, frame) === false)
            continue;
        } else if (pass instanceof AfterimagePass) {
          pass.render(renderer, dest, this.readBuffer, this.#camera);
        } else if (pass instanceof UnrealBloomPass) {
          if (!Number.isFinite(pass.radius) || pass.radius < 0 || pass.radius > 1)
            throw RangeError('Expected Bloom radius in [0,1]');
          if (![pass.threshold, pass.strength].every((v) => Number.isFinite(v) && v >= 0))
            throw RangeError('Expected finite nonnegative Bloom strength and threshold');
          this.#bloom ??= new BloomPyramid();
          this.#bloom.render(renderer, this.readBuffer, world.camera, pass, dest, fused);
        } else {
          if (pass instanceof OutputPass)
            pass.uniforms.displayExposure.value = film >= 0 ? -1 : displayExposure(renderer);
          pass.uniforms[pass.textureID].value = this.readBuffer.texture;
          const { tViewDepth, tNormalMaterial } = pass.uniforms;
          const bindVelocity = pass.uniforms.tVelocity?.value === null;
          const bindDepth = tViewDepth?.value === null;
          const bindNormal = tNormalMaterial?.value === null;
          try {
            if (bindVelocity) pass.uniforms.tVelocity.value = frame.velocity;
            if (bindDepth) tViewDepth.value = data.depth;
            if (bindNormal) tNormalMaterial.value = data.normalMaterial;
            renderer.setRenderTarget(dest);
            renderer.render(pass.scene, this.#camera);
          } finally {
            if (bindVelocity) pass.uniforms.tVelocity.value = null;
            if (bindDepth) tViewDepth.value = null;
            if (bindNormal) tNormalMaterial.value = null;
          }
        }
        if (dest) [this.readBuffer, this.writeBuffer] = [this.writeBuffer, this.readBuffer];
      }
    } finally {
      restore?.();
      target.tideCameraOutput = savedOutput;
      renderer.setRenderTarget(prior);
    }
  }
  dispose() {
    this.#bloom?.dispose();
    this.#bloom = undefined;
    this.resetHistory();
    this.#velocity?.dispose();
    this.#velocity = undefined;
    this.#depth?.dispose();
    this.#surface?.dispose();
    this.#depth = this.#surface = undefined;
    for (const t of this.#buffers) t.dispose();
  }
}
