// Pipeline-owned camera targets and fullscreen passes.
import { CameraHistory } from './camera-history.js';
import { ObjectMotion } from './object-motion.js';
import { trace, resolve, filterReflection, antialias } from './reflection-shaders.js';
import {
  ACESFilmicToneMapping,
  HalfFloatType,
  Matrix4,
  Mesh,
  NearestFilter,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
} from './three.core.js';
export class ReflectionTargets {
  history = new CameraHistory();
  motion = new ObjectMotion();
  levels = [];
  size = new Vector2();
  screen = new Scene();
  camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  constructor() {
    this.surface = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    this.radiance = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    this.surface.texture.minFilter = this.surface.texture.magFilter = NearestFilter;
    this.surface.opaqueOnly = true;
    this.surface.tideCameraOutput = 'normal-material';
    const params = {
      sceneMap: null,
      depthMap: null,
      materialMap: this.surface.texture,
      pixelSize: new Vector2(),
      focal: new Vector2(),
      cameraNear: 0.01,
      controls: new Vector4(),
      composite: new Vector4(),
      outputMode: new Vector2(),
      bgInner: new Vector3(),
      bgOuter: new Vector3(),
      radial: new Vector2(),
    };
    this.params = params;
    const material = (fragmentShader, values) =>
      new ShaderMaterial({
        uniforms: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])),
        depthWrite: false,
        depthTest: false,
        vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader,
      });
    this.traceMaterial = material(trace, {
      ...params,
      previousColor: null,
      previousDepth: null,
      motionMap: null,
      motionValid: 0,
      previousClipFromView: new Matrix4(),
      historyValid: 0,
    });
    this.material = material(resolve, {
      ...params,
      reflectionMap: this.radiance.texture,
      reflection1: null,
      reflection2: null,
      reflection3: null,
      reflection4: null,
    });
    this.antialias = material(antialias, {
      sceneMap: null,
      pixelSize: params.pixelSize,
      outputMode: params.outputMode,
    });
    this.filter = material(filterReflection, {
      source: this.radiance.texture,
      stride: new Vector2(),
      kernel: 1,
    });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.screen.isQuadMesh = true;
    this.screen.add(this.quad);
    this.rays = new Scene();
    this.rays.isQuadMesh = true;
    const traceQuad = new Mesh(this.quad.geometry, this.traceMaterial);
    traceQuad.frustumCulled = false;
    this.rays.add(traceQuad);
  }
  #filter(renderer, w, h, quality) {
    const inputs = this.material.uniforms;
    if (!quality) {
      for (const level of this.levels) level.dispose();
      this.levels.length = 0;
    }
    this.quad.material = this.filter;
    try {
      for (let i = 1; i <= 4; i++) {
        const input = inputs['reflection' + i];
        if (!quality) {
          input.value = this.radiance.texture;
          continue;
        }
        const level = (this.levels[i - 1] ??= new WebGLRenderTarget(1, 1, {
          type: HalfFloatType,
          depthBuffer: false,
        }));
        level.setSize(Math.max(1, w >> i), Math.max(1, h >> i));
        this.filter.uniforms.stride.value.set(i / w, i / h);
        this.filter.uniforms.kernel.value = quality;
        renderer.setRenderTarget(level);
        renderer.render(this.screen, this.camera);
        input.value = level.texture;
      }
    } finally {
      this.quad.material = this.material;
    }
  }
  get attachments() {
    // History may have swapped by now. Borrow exactly what the resolve sampled.
    const u = this.traceMaterial.uniforms;
    const result = { depth: this.material.uniforms.depthMap.value, normalMaterial: this.surface.texture };
    // Object motion is relative to the SSR camera's previous successful frame.
    Object.defineProperty(result, 'motion', { value: {
      objectMap: u.motionValid.value ? u.motionMap.value : null,
      unsupported: this.motion.unsupported,
    } });
    return result;
  }
  draw(renderer, { effect, beauty, blur, aa, mode, gradient }, destination = null, inputs) {
    const { scene, camera } = beauty;
    const p = this.params;
    const { x: w, y: h } = destination
      ? this.size.set(destination.width, destination.height)
      : renderer.getDrawingBufferSize(this.size);
    if (!w || !h) {
      this.history.reset();
      return null;
    }
    if (
      !camera.isPerspectiveCamera ||
      !(camera.near > 0) ||
      camera.far >= 65504 ||
      !(camera.far > camera.near) ||
      camera.view?.enabled ||
      camera.filmOffset
    )
      throw Error('SSR requires a centered perspective camera with a finite FP16 range');
    const q = effect.quality.value,
      gain = effect.intensity.value,
      range = effect.maxDistance.value,
      thickness = effect.thickness.value;
    if (
      ![q, gain, range, thickness, blur].every((x) => Number.isFinite(x) && x >= 0) ||
      q > 1 ||
      gain > 1 ||
      blur > 1 ||
      ![1, 2, 3].includes(effect.blurQuality)
    )
      throw RangeError('Invalid SSR controls');
    if (!destination && ![NoToneMapping, ACESFilmicToneMapping].includes(renderer.toneMapping))
      throw Error('SSR supports no tone mapping or ACES');
    p.radial.set(0, 0);
    if (gradient) {
      p.radial.set(gradient.low, 1 / (gradient.high - gradient.low));
      p.bgInner.fromArray(gradient.inner.toArray());
      p.bgOuter.fromArray(gradient.outer.toArray());
    }
    p.focal.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
    this.traceMaterial.uniforms.cameraNear.value = camera.near;
    p.pixelSize.set(1 / w, 1 / h);
    p.controls.set(q, gain, range, thickness);
    p.composite.set(blur, +effect.binaryRefine, +aa, effect.blurQuality);
    // The shader translator omits colorspace_fragment for offscreen passes.
    // Defer ACES there too, including when the edge filter is the last draw.
    p.outputMode.set(
      !destination && renderer.toneMapping === ACESFilmicToneMapping
        ? renderer.toneMappingExposure
        : -1,
      mode,
    );
    const temporal = effect.temporal && gain > 0 && range > 0;
    const track = temporal || !!inputs?.velocity;
    const { current, previous } = this.history.begin(beauty, w, h, track);
    const prior = renderer.getRenderTarget();
    try {
      this.surface.setSize(w, h);
      this.surface.shadeBackground =
        current.depth.shadeBackground =
        current.color.shadeBackground =
          !!gradient;
      renderer.setRenderTarget(this.surface);
      renderer.render(scene, camera);
      const velocity = this.motion.capture(
        renderer,
        scene,
        camera,
        current.depth,
        previous,
        track,
      );
      const key = Symbol.for('tide3d.planarReflection');
      if (inputs?.mirror) current.color[key] = inputs.mirror;
      try {
        renderer.setRenderTarget(current.color);
        renderer.render(scene, camera);
      } finally {
        if (inputs?.mirror) delete current.color[key];
      }
      for (const { uniforms } of [this.traceMaterial, this.material]) {
        uniforms.sceneMap.value = current.color.texture;
        uniforms.depthMap.value = current.depth.texture;
      }
      // On a cold frame, bind valid current textures even though the shader
      // skips history. Camera matrices are current after the scene renders.
      const u = this.traceMaterial.uniforms;
      u.historyValid.value = temporal && previous && !this.motion.unsupported ? 1 : 0;
      u.motionMap.value = velocity ?? current.depth.texture;
      u.motionValid.value = velocity ? 1 : 0;
      u.previousColor.value = (previous ?? current).color.texture;
      u.previousDepth.value = (previous ?? current).depth.texture;
      if (previous)
        u.previousClipFromView.value.multiplyMatrices(previous.clip, camera.matrixWorld);
      this.radiance.setSize(w, h);
      renderer.setRenderTarget(this.radiance);
      renderer.render(this.rays, this.camera);
      this.#filter(renderer, w, h, blur && gain && range ? effect.blurQuality : 0);
      if (aa) {
        this.composite ??= new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
        this.composite.setSize(w, h);
        renderer.setRenderTarget(this.composite);
        renderer.render(this.screen, this.camera);
        this.antialias.uniforms.sceneMap.value = this.composite.texture;
        this.quad.material = this.antialias;
      } else if (this.composite) {
        this.composite.dispose();
        this.composite = undefined;
        this.antialias.uniforms.sceneMap.value = null;
      }
      renderer.setRenderTarget(destination);
      renderer.render(this.screen, this.camera);
    } finally {
      this.quad.material = this.material;
      renderer.setRenderTarget(prior);
    }
    if (this.motion.unsupported) this.history.reset();
    else this.history.commit(beauty, track);
    if (!gain || !range) return null;
    if (!temporal || !previous || this.motion.unsupported) return 'current-frame';
    return this.motion.count ? 'object-reprojection' : 'camera-reprojection';
  }
  dispose() {
    this.traceMaterial.dispose();
    for (const level of this.levels) level.dispose();
    this.levels.length = 0;
    this.composite?.dispose();
    this.composite = undefined;
    this.antialias.dispose();
    this.filter.dispose();
    this.radiance.dispose();
    this.surface.dispose();
    this.history.dispose();
    this.motion.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
