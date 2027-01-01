// Linear, renderer-owned GPU inputs. No browser clock or pixel readback.
import {
  HalfFloatType,
  NearestFilter,
  Matrix4,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  PlaneGeometry,
  PerspectiveCamera,
  LinearMipmapLinearFilter,
} from '@tide3d/three';
import { acesCurve } from './bloom-glsl.js';
import { fullscreen } from './effects.js';

function finite(v, min, max, label) {
  if (!Number.isFinite(v) || v < min || v > max) throw RangeError('Invalid ' + label);
  return v;
}
function buffer(nearest = false, count = 1) {
  const t = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false, count });
  if (nearest) for (const m of t.textures) m.minFilter = m.magFilter = NearestFilter;
  return t;
}
class Filter {
  constructor(code, props) {
    this.u = { imageMap: { value: null } };
    for (const [name, value] of Object.entries(props)) this.u[name] = { value };
    this.quad = fullscreen(new PlaneGeometry(2, 2), this.u, code, true);
  }
  draw(frame, input, output) {
    this.u.imageMap.value = input;
    frame.renderer.setRenderTarget(output);
    frame.renderer.render(this.quad.scene, frame.screen);
  }
  dispose() {
    this.quad.mesh.geometry.dispose();
    this.quad.mesh.material.dispose();
  }
}

export class DynamicResolution {
  scale = 1;
  #sum = 0;
  #n = 0;
  #cool = 0;
  constructor({ budgetMs = 16.67, minScale = 0.6, maxScale = 1, window = 30 } = {}) {
    this.budgetMs = finite(budgetMs, 1, 1000, 'frame budget');
    this.minScale = finite(minScale, 0.1, 1, 'minimum scale');
    this.maxScale = this.scale = finite(maxScale, minScale, 1, 'maximum scale');
    if (!Number.isInteger(window) || window < 1) throw RangeError('Invalid frame window');
    this.window = window;
  }
  sample(ms) {
    if (!Number.isFinite(ms) || ms <= 0 || ms > 1000) return this.scale;
    this.#sum += ms;
    if (++this.#n < this.window) return this.scale;
    const ratio = this.#sum / this.#n / this.budgetMs;
    this.#n = this.#sum = 0;
    if (this.#cool) this.#cool--;
    if (ratio > 1.12) {
      this.scale = Math.max(this.minScale, this.scale - Math.min(0.15, (ratio - 1) * 0.4));
      this.#cool = 3;
    } else if (ratio < 0.85 && !this.#cool) this.scale = Math.min(this.maxScale, this.scale + 0.05);
    return this.scale;
  }
}

// Explicit HDR levels are usable on hosts without filtered FP16 mip attachments.
export class HDRPyramid {
  #targets = [];
  #filter = new Filter(
    `
uniform vec2 stepUV;
void main(){
 vec2 a=stepUV*.5,b=vec2(a.x,-a.y);
 gl_FragColor=.25*(texture2D(imageMap,vUv+a)+texture2D(imageMap,vUv-a)+
                   texture2D(imageMap,vUv+b)+texture2D(imageMap,vUv-b));
}`,
    { stepUV: new Vector2() },
  );
  constructor(levels = 6) {
    if (!Number.isInteger(levels) || levels < 1 || levels > 16)
      throw RangeError('Invalid pyramid levels');
    this.levels = levels;
  }
  render(renderer, source, camera) {
    const prior = renderer.getRenderTarget(),
      out = [];
    try {
      for (let i = 0; i < this.levels && (source.width > 1 || source.height > 1); i++) {
        const t = (this.#targets[i] ??= buffer());
        this.#filter.u.stepUV.value.set(1 / source.width, 1 / source.height);
        t.setSize(Math.ceil(source.width / 2), Math.ceil(source.height / 2));
        this.#filter.draw({ renderer, screen: camera }, source.texture, t);
        out.push(t.texture);
        source = t;
      }
    } finally {
      renderer.setRenderTarget(prior);
    }
    return out;
  }
  dispose() {
    for (const t of this.#targets) t.dispose();
    this.#filter.dispose();
  }
}

// Ping-pong linear color. Swap only after the writer has returned and
// restored the destination. An exception or a resize invalidates both reads.
export class FrameHistory {
  #pair = [buffer(), buffer()];
  #owner;
  #valid = false;
  #writing = false;
  get texture() {
    return this.#valid ? this.#pair[0].texture : null;
  }
  render(renderer, width, height, write) {
    if (this.#writing) throw Error('Recursive history update');
    if (![width, height].every((v) => Number.isSafeInteger(v) && v > 0))
      throw RangeError('Invalid history dimensions');
    if (this.#owner !== renderer) this.dispose();
    this.#owner = renderer;
    const [last, next] = this.#pair;
    if (last.width !== width || last.height !== height) this.reset();
    const previous = this.texture;
    this.reset();
    const prior = renderer.getRenderTarget();
    this.#writing = true;
    try {
      next.setSize(width, height);
      renderer.setRenderTarget(next);
      const result = write(previous, next);
      if (result?.then) throw Error('History writer must be synchronous');
    } finally {
      this.#writing = false;
      renderer.setRenderTarget(prior);
    }
    this.#pair.reverse();
    this.#valid = true;
    return this.texture;
  }
  reset() {
    this.#valid = false;
  }
  dispose() {
    this.reset();
    this.#owner = undefined;
    for (const t of this.#pair) t.dispose();
  }
}

export class CameraEffect {
  enabled = true;
  get needsDepth() {
    return false;
  }
  needsSurface = false;
  needsVelocity = false;
  reset() {}
  dispose() {}
}

// The third and fourth channels store prior and current positive view depth.
// A negative prior depth explicitly rejects history at new/invalid surfaces.
export class CameraVelocity {
  #tracker;
  #clip = new Matrix4();
  #valid = false;
  #target = buffer(true);
  #pass = new Filter(
    `
uniform sampler2D objectMap;
uniform mat4 previousViewClip;
uniform vec4 projectionData;
uniform float validFrame,objectValid;
void main(){
 float z=texture2D(imageMap,vUv).a;
 vec3 pos=vec3((vUv*2.-1.+projectionData.zw)/projectionData.xy,-1.)*z;
 vec4 clip=previousViewClip*vec4(pos,1.);
 vec4 obj=texture2D(objectMap,vUv);
 if(objectValid>.5 && obj.z!=0. && abs(obj.a-z)<max(.001,z*.001))clip=vec4(obj.xy,0.,obj.z);
 vec2 uv=clip.xy/max(.001,clip.w)*.5+.5;
 bool ok=validFrame>.5 && z<65500. && clip.w>0. && all(greaterThanEqual(uv,vec2(0.))) && all(lessThanEqual(uv,vec2(1.)));
 gl_FragColor=vec4(ok?vUv-uv:vec2(0.),ok?min(clip.w,65504.):-1.,z);
}`,
    {
      objectMap: null,
      previousViewClip: new Matrix4(),
      projectionData: new Vector4(),
      validFrame: 0,
      objectValid: 0,
    },
  );
  capture(renderer, world, target) {
    this.#tracker ??= renderer.createMotionTracker();
    const objectMap = this.#tracker.capture(
      renderer,
      world.scene,
      world.camera,
      target,
      this.#valid ? { clip: this.#clip } : null,
      true,
    );
    return { objectMap, unsupported: this.#tracker.unsupported };
  }
  render(frame, data) {
    // Unsupported object motion still permits camera reprojection.
    const { camera, width, height } = frame;
    const u = this.#pass.u,
      m = camera.projectionMatrix.elements;
    u.previousViewClip.value.multiplyMatrices(this.#clip, camera.matrixWorld);
    u.projectionData.value.set(m[0], m[5], m[8], m[9]);
    u.objectMap.value = data.objectMap ?? data.depth;
    u.objectValid.value = data.objectMap && !data.unsupported ? 1 : 0;
    u.validFrame.value = this.#valid ? 1 : 0;
    this.#target.setSize(width, height);
    this.#pass.draw(frame, data.depth, this.#target);
    this.#clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.#valid = true;
    return this.#target.texture;
  }
  reset() {
    this.#valid = false;
  }
  dispose() {
    this.#tracker?.dispose();
    this.#target.dispose();
    this.#pass.dispose();
    this.reset();
  }
}

export class MotionBlurPass extends CameraEffect {
  needsVelocity = true;
  #pass = new Filter(
    `
uniform sampler2D velocityMap;
uniform float shutter;
void main(){
 vec4 v=texture2D(velocityMap,vUv);
 vec2 d=v.xy*shutter/max(1.,length(v.xy)*10.);
 vec3 c=texture2D(imageMap,vUv).rgb;
 float weight=1.;
 for(int i=1;i<=8;i++){
  vec2 uv=vUv-d*float(i)/8.;
  float w=step(abs(texture2D(velocityMap,uv).a-v.a),.05*v.a+.01);
  c+=texture2D(imageMap,uv).rgb*w; weight+=w;
 }
 gl_FragColor=vec4(c/weight,1.);
}`,
    { velocityMap: null, shutter: 0 },
  );
  constructor({ shutter = 0.5 } = {}) {
    super();
    this.shutter = shutter;
  }
  render(frame, input, output) {
    this.#pass.u.shutter.value = finite(this.shutter, 0, 2, 'shutter');
    this.#pass.u.velocityMap.value = frame.velocity;
    this.#pass.draw(frame, input.texture, output);
  }
  dispose() {
    this.#pass.dispose();
  }
}

export class TemporalAAPass extends CameraEffect {
  needsVelocity = true;
  #history = new FrameHistory();
  #index = 0;
  #copy = new Filter('void main(){gl_FragColor=vec4(texture2D(imageMap,vUv).rgb,1.);}', {});
  #resolve = new Filter(
    `
uniform sampler2D velocityMap,priorMap;
uniform float blendWeight;
uniform vec2 pixel;
void main(){
 vec4 v=texture2D(velocityMap,vUv);
 vec4 prior=texture2D(priorMap,vUv-v.xy);
 vec3 c=texture2D(imageMap,vUv).rgb,lo=c,hi=c;
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
   vec3 s=texture2D(imageMap,vUv+vec2(float(x),float(y))*pixel).rgb;
   lo=min(lo,s);hi=max(hi,s);
 }
 float w=v.z>0.&&abs(prior.a-v.z)<max(.025,.02*v.z)?blendWeight:0.;
 gl_FragColor=vec4(mix(c,clamp(prior.rgb,lo,hi),w),v.a);
}`,
    { velocityMap: null, priorMap: null, blendWeight: 0, pixel: new Vector2() },
  );
  constructor({ historyWeight = 0.85 } = {}) {
    super();
    this.historyWeight = historyWeight;
  }
  jitter(camera, w, h) {
    const m = camera.projectionMatrix,
      old = m.clone(),
      inv = camera.projectionMatrixInverse.clone();
    const i = this.#index % 8;
    m.elements[8] += (2 * ([0.5, 0.25, 0.75, 0.125, 0.625, 0.375, 0.875, 0.0625][i] - 0.5)) / w;
    m.elements[9] += (2 * ([1, 2, 1 / 3, 4 / 3, 7 / 3, 2 / 3, 5 / 3, 8 / 3][i] / 3 - 0.5)) / h;
    camera.projectionMatrixInverse.copy(m).invert();
    return () => {
      m.copy(old);
      camera.projectionMatrixInverse.copy(inv);
    };
  }
  render(frame, input, output) {
    const u = this.#resolve.u;
    u.velocityMap.value = frame.velocity;
    u.pixel.value.set(1 / frame.width, 1 / frame.height);
    const weight = finite(this.historyWeight, 0, 1, 'history weight');
    const texture = this.#history.render(
      frame.renderer,
      frame.width,
      frame.height,
      (previous, next) => {
        u.priorMap.value = previous ?? input.texture;
        u.blendWeight.value = previous ? weight : 0;
        this.#resolve.draw(frame, input.texture, next);
      },
    );
    this.#copy.draw(frame, texture, output);
    this.#index++;
  }
  reset() {
    this.#history.reset();
    this.#index = 0;
  }
  dispose() {
    this.reset();
    this.#resolve.dispose();
    this.#copy.dispose();
    this.#history.dispose();
  }
}

export class AutoExposurePass extends CameraEffect {
  #history = new FrameHistory();
  #meter = new Filter(
    `
uniform sampler2D priorMap;
uniform vec4 settings;
void main(){
 float total=0.,weights=0.;
 for(int i=0;i<16;i++)for(int j=0;j<16;j++){
  vec2 uv=(vec2(float(i),float(j))+.5)/16.;
  float w=1.-smoothstep(.2,.85,length(uv-.5));
  float l=dot(texture2D(imageMap,uv).rgb,vec3(.2126,.7152,.0722));
  total+=w*log2(max(l,.0001));weights+=w;
 }
 float goal=clamp(settings.x/exp2(total/weights),settings.y,settings.z);
 float old=texture2D(priorMap,vec2(.5)).r;
 gl_FragColor=vec4(mix(old,goal,settings.w),0.,0.,1.);
}`,
    { priorMap: null, settings: new Vector4() },
  );
  #apply = new Filter(
    `
uniform sampler2D exposureMap;
void main(){
 vec4 src=texture2D(imageMap,vUv);
 gl_FragColor=vec4(min(src.rgb*texture2D(exposureMap,vec2(.5)).r,vec3(65504.)),src.a);
}`,
    { exposureMap: null },
  );
  constructor({ key = 0.18, min = 0.25, max = 4, seconds = 1 } = {}) {
    super();
    Object.assign(this, { key, min, max, seconds });
  }
  render(frame, input, output) {
    const u = this.#meter.u;
    const adaptation = 1 - Math.exp(-frame.delta / finite(this.seconds, 0.001, 3600, 'seconds'));
    this.#apply.u.exposureMap.value = this.#history.render(
      frame.renderer,
      1,
      1,
      (previous, next) => {
        u.priorMap.value = previous ?? input.texture;
        u.settings.value.set(
          finite(this.key, 0, 64, 'exposure key'),
          finite(this.min, 0, 65504, 'min'),
          finite(this.max, this.min, 65504, 'max'),
          previous ? adaptation : 1,
        );
        this.#meter.draw(frame, input.texture, next);
      },
    );
    this.#apply.draw(frame, input.texture, output);
  }
  reset() {
    this.#history.reset();
  }
  dispose() {
    this.#apply.dispose();
    this.#meter.dispose();
    this.#history.dispose();
  }
}

// A sampleable orthographic light-depth capture. Kept separate from the
// renderer's private atlas so a later camera cannot overwrite a borrowed map.
export class DirectionalDepth {
  target = buffer(true);
  matrix = new Matrix4();
  constructor(light, size = 512) {
    if (!light?.isDirectionalLight) throw TypeError('Expected a DirectionalLight');
    this.light = light;
    if (!Number.isInteger(size)) throw RangeError('Invalid shadow size');
    finite(size, 1, 4096, 'shadow size');
    this.target.depthBuffer = true;
    this.target.tideCameraOutput = 'color-depth';
    this.target.opaqueOnly = true;
    this.target.castersOnly = true;
    this.target.setSize(size, size);
  }
  get texture() {
    return this.target.texture;
  }
  capture(renderer, scene) {
    const prior = renderer.getRenderTarget(),
      shadow = renderer.shadowMap.enabled;
    try {
      this.light.updateWorldMatrix(true, false);
      this.light.target.updateWorldMatrix(true, false);
      this.light.shadow.updateMatrices(this.light);
      const camera = this.light.shadow.camera;
      if (camera.far > 65504) throw RangeError('Light depth exceeds FP16 range');
      this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // XY are clip coordinates, Z is light-space distance, independent of NDC convention.
      for (let i = 2; i < 16; i += 4)
        this.matrix.elements[i] = -camera.matrixWorldInverse.elements[i];
      renderer.shadowMap.enabled = false;
      renderer.setRenderTarget(this.target);
      renderer.render(scene, camera);
    } finally {
      renderer.shadowMap.enabled = shadow;
      renderer.setRenderTarget(prior);
    }
  }
  dispose() {
    this.target.dispose();
  }
}

export class VolumetricFog extends CameraEffect {
  needsDepth = true;
  #volume = buffer(true, 2);
  #scatter = new Filter(
    `
uniform mat4 viewWorld,shadowClip;
uniform vec4 projectionData,settings,air;
uniform vec3 sunDir,sunColor,ambient,boxMin,boxMax;
uniform vec2 depthSize;
uniform sampler2D shadowTex;
void main(){
 // Color targets filter linearly. Fetch the nearest depth sample even
 // when borrowing the scene alpha channel for the low-res scatter pass.
 vec2 st=depthSize.x>0. ? (floor(vUv*depthSize)+.5)/max(depthSize,vec2(1.)) : vUv;
 float depth=texture2D(imageMap,st).a;
 vec3 ray=vec3((vUv*2.-1.+projectionData.zw)/projectionData.xy,-1.);
 float dist=min(depth*length(ray),settings.y);
 vec3 dir=normalize(mat3(viewWorld)*ray);
 float mu=dot(dir,sunDir), g=settings.z;
 float phase=(1.-g*g)/pow(max(.01,1.+g*g-2.*g*mu),1.5);
 vec3 sum=vec3(0.);
 float trans=1.,ds=dist/settings.w;
 float jitter=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))));
 for(int i=0;i<96;i++){
   if(float(i)>=settings.w)break;
   vec3 p=viewWorld[3].xyz+dir*(float(i)+jitter)*ds;
   vec3 q=(shadowClip*vec4(p,1.)).xyz;
   vec2 uv=q.xy*.5+.5;
   float vis=1.;
   if(air.z>.5 && all(lessThan(abs(q.xy),vec2(1.))) && q.z>0.)
     vis=step(q.z-air.w,texture2D(shadowTex,uv).a);
   float sigma=settings.x*exp(-max(0.,p.y)*air.x);
   if(all(greaterThanEqual(p,boxMin))&&all(lessThanEqual(p,boxMax)))sigma*=air.y;
   float stepT=exp(-ds*sigma);
   sum+=trans*(1.-stepT)*(ambient+sunColor*phase*vis);
   trans*=stepT;
 }
 gl_FragData[0]=vec4(sum,trans);
 gl_FragData[1]=vec4(depth,0.,0.,1.);
}`,
    {
      viewWorld: null,
      shadowClip: new Matrix4(),
      projectionData: new Vector4(),
      settings: new Vector4(),
      air: new Vector4(),
      sunDir: new Vector3(),
      sunColor: new Vector3(),
      ambient: new Vector3(),
      boxMin: new Vector3(),
      boxMax: new Vector3(),
      shadowTex: null,
      depthSize: new Vector2(),
    },
  );
  #combine = new Filter(
    `
uniform sampler2D scattering,coarseDepth,fullDepth;
uniform float packedDepth;
uniform vec2 size;
void main(){
 float z=texture2D(fullDepth,vUv).a;
 vec2 p=vUv*size-.5,f=fract(p);
 vec4 fog=vec4(0.);float sum=0.;
 for(int i=0;i<2;i++)for(int j=0;j<2;j++){
  vec2 offset=vec2(float(i),float(j));
  vec2 uv=(floor(p)+offset+.5)/size;
  float d=texture2D(coarseDepth,uv).r;
  vec2 w=mix(1.-f,f,offset);
  float weight=w.x*w.y/(1.+abs(d-z)/(.01+.02*z));
  fog+=texture2D(scattering,uv)*weight;sum+=weight;
 }
 fog/=max(sum,1.e-9);
 vec4 c=texture2D(imageMap,vUv);
 gl_FragColor=vec4(c.rgb*fog.a+fog.rgb,packedDepth>0. ? 1. : c.a);
}`,
    { scattering: null, coarseDepth: null, fullDepth: null, size: new Vector2(), packedDepth: 0 },
  );
  constructor(
    light,
    {
      packDepth = false,
      density = 0.018,
      heightFalloff = 0.15,
      anisotropy = 0.55,
      steps = 24,
      resolutionScale = 0.5,
      shadows = true,
      shadowSize = 512,
      maxDistance = 120,
      ambient = new Vector3(0.12, 0.16, 0.22),
      local = null,
      bias = 0.04,
    } = {},
  ) {
    super();
    this.depth = new DirectionalDepth(light, shadowSize);
    Object.assign(this, {
      packDepth,
      density,
      heightFalloff,
      anisotropy,
      steps,
      resolutionScale,
      shadows,
      maxDistance,
      ambient,
      local,
      bias,
    });
  }
  render(frame, input, output) {
    const { camera, renderer, scene } = frame,
      u = this.#scatter.u,
      m = camera.projectionMatrix.elements;
    const scale = finite(this.resolutionScale, 0.1, 1, 'volume scale');
    this.#volume.setSize(Math.ceil(frame.width * scale), Math.ceil(frame.height * scale));
    if (!Number.isInteger(this.steps)) throw RangeError('Invalid volume step count');
    u.settings.value.set(
      finite(this.density, 0, 100, 'density'),
      finite(this.maxDistance, 0.01, 65504, 'distance'),
      finite(this.anisotropy, -0.98, 0.98, 'anisotropy'),
      finite(this.steps, 1, 96, 'steps'),
    );
    u.air.value.set(
      finite(this.heightFalloff, 0, 100, 'falloff'),
      finite(this.local?.multiplier ?? 1, 0, 100, 'multiplier'),
      this.shadows ? 1 : 0,
      finite(this.bias, 0, 100, 'bias'),
    );
    u.boxMin.value.copy(this.local?.min ?? new Vector3(1, 1, 1));
    u.boxMax.value.copy(this.local?.max ?? new Vector3());
    if (this.shadows) this.depth.capture(renderer, scene);
    u.shadowClip.value = this.depth.matrix;
    u.shadowTex.value = this.shadows ? this.depth.texture : frame.depth;
    u.viewWorld.value = camera.matrixWorld;
    u.projectionData.value.set(m[0], m[5], m[8], m[9]);
    const light = this.depth.light;
    light
      .getWorldPosition(u.sunDir.value)
      .sub(light.target.getWorldPosition(new Vector3()))
      .normalize();
    u.sunColor.value
      .set(light.color.r, light.color.g, light.color.b)
      .multiplyScalar(light.visible ? light.intensity / (4 * Math.PI) : 0);
    u.ambient.value.copy(this.ambient);
    const packed = frame.depth === input.texture;
    u.depthSize.value.set(packed ? frame.width : 0, packed ? frame.height : 0);
    this.#scatter.draw(frame, frame.depth, this.#volume);
    const c = this.#combine.u;
    c.packedDepth.value = Number(packed);
    c.fullDepth.value = frame.depth;
    c.scattering.value = this.#volume.textures[0];
    c.coarseDepth.value = this.#volume.textures[1];
    c.size.value.set(this.#volume.width, this.#volume.height);
    this.#combine.draw(frame, input.texture, output);
  }
  dispose() {
    this.#volume.dispose();
    this.depth.dispose();
    this.#scatter.dispose();
    this.#combine.dispose();
  }
}

// AgX coefficients follow three.js r188 tonemapping_pars_fragment (THREE-LICENSE.txt).
// Display-linear AgX approximation with a strip of N blue slices for the 3D LUT.
// Input/output LUT values are display-linear, red varies fastest.
export class FilmPass extends CameraEffect {
  get needsDepth() {
    return this.flare > 0;
  }
  #time = 0;
  reset() {
    this.#time = 0;
  }
  #pass = new Filter(
    `
${acesCurve}
uniform vec3 balance,shadows,highlights;
uniform vec4 optics;
uniform vec2 texelSize;
uniform sampler2D dirtMap;
uniform vec4 lens,grade;
uniform vec2 sunUV;
uniform sampler2D depthTex,lookupMap;
uniform float lutSize,clockTime;
vec3 agx(vec3 x){
 mat3 to2020=mat3(.627404,.069097,.016391,.329283,.919540,.088013,.043313,.011362,.895595);
 mat3 inset=mat3(.856627,.137318,.111898,.095121,.761242,.076799,.048252,.10144,.811303);
 mat3 outset=mat3(1.127101,-.141329,-.141329,-.110607,1.157823,-.110607,-.016494,-.016494,1.251936);
 mat3 from2020=mat3(1.660491,-.12455,-.018151,-.587641,1.1329,-.100579,-.07285,-.008349,1.11873);
 vec3 v=clamp((log2(max(inset*to2020*x,vec3(1.e-8)))+12.47393)/16.5,0.,1.);
 vec3 q=v*v,p=q*q;
 v=15.5*p*q-40.14*p*v+31.96*p-6.868*q*v+.4298*q+.1191*v-.00232;
 return clamp(from2020*pow(max(outset*v,vec3(0.)),vec3(2.2)),0.,1.);
}
vec3 lut(vec3 x){
 vec3 p=x*(lutSize-1.);
 vec2 uv=(p.xy+vec2(floor(p.z)*lutSize,0.)+.5)/vec2(lutSize*lutSize,lutSize);
 return mix(texture2D(lookupMap,uv).rgb,texture2D(lookupMap,uv+vec2(1./lutSize,0.)).rgb,fract(p.z));
}
void main(){
 vec2 d=vUv-.5,shift=d*dot(d,d)*lens.x;
 vec3 c=texture2D(imageMap,vUv).rgb;
 c.r=texture2D(imageMap,vUv+shift).r;
 c.b=texture2D(imageMap,vUv-shift).b;
 float vis=step(65500.,texture2D(depthTex,sunUV).a);
 vec2 a=vUv-sunUV,b=d+(sunUV-.5)*.55;
 c+=vec3(1.,.75,.45)*lens.y*vis*(exp(-dot(a,a)*90.)+.15*exp(-dot(b,b)*300.));
 if(optics.z>0.){
   vec3 halo=vec3(0.);
   for(int i=1;i<=8;i++){
     float t=float(i)/8.;
     vec2 off=vec2(t*t*.12,0.);
     vec3 l=texture2D(imageMap,vUv-off).rgb;
     vec3 r=texture2D(imageMap,vUv+off).rgb;
     halo+=(max(l-1.,0.)+max(r-1.,0.))*(1.-.8*t);
   }
   c+=optics.z*halo*.1;
 }
 if(optics.y>0.){
   float light=smoothstep(.35,1.5,max(c.r,max(c.g,c.b)));
   c+=light*texture2D(dirtMap,vUv).rgb*optics.y;
 }
 if(optics.w>0.){
   vec2 dx=vec2(texelSize.x,0.),dy=vec2(0.,texelSize.y);
   vec3 mid=texture2D(imageMap,vUv).rgb;
   vec3 mean=.25*(texture2D(imageMap,vUv+dx).rgb+texture2D(imageMap,vUv-dx).rgb+
                  texture2D(imageMap,vUv+dy).rgb+texture2D(imageMap,vUv-dy).rgb);
   vec3 edge=(mid-mean)/(mid+mean+.05);
   c=max(c+optics.w*(mid-mean)/(1.+8.*dot(edge,edge)),0.);
 }
 vec3 linearColor=clamp(c*balance*grade.x,0.,65504.);
 c=agx(linearColor);
 if(optics.x>0.)c=mix(c,tideAces(linearColor,1.),optics.x);
 float y=dot(c,vec3(.2126,.7152,.0722));
 c=mix(vec3(y),c,grade.y)*mix(shadows,highlights,smoothstep(.05,.85,y));
 c=clamp((c-.5)*grade.z+.5,0.,1.);
 if(lutSize>1.)c=mix(c,lut(c),grade.w);
 c*=1.-lens.z*dot(d,d);
 float noise=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))+clockTime));
 c+=vec3((noise-.5)*lens.w);
 gl_FragColor=vec4(clamp(c,0.,1.),1.);
}`,
    {
      optics: new Vector4(),
      texelSize: new Vector2(),
      dirtMap: null,
      balance: null,
      shadows: null,
      highlights: null,
      lens: new Vector4(),
      grade: new Vector4(),
      sunUV: null,
      depthTex: null,
      lookupMap: null,
      lutSize: 0,
      clockTime: 0,
    },
  );
  constructor({
    balance = new Vector3(1, 1, 1),
    shadows = new Vector3(1, 1, 1),
    highlights = new Vector3(1, 1, 1),
    acesMix = 0,
    dirtMap = null,
    dirtStrength = 1,
    streak = 0,
    sharpen = 0,
    aberration = 0,
    flare = 0,
    sunUV = new Vector2(0.5, 0.5),
    vignette = 0,
    grain = 0,
    exposure = 1,
    saturation = 1,
    contrast = 1,
    lut = null,
    lutStrength = 1,
  } = {}) {
    super();
    Object.assign(this, {
      balance,
      shadows,
      highlights,
      acesMix,
      dirtMap,
      dirtStrength,
      streak,
      sharpen,
      aberration,
      flare,
      sunUV,
      vignette,
      grain,
      exposure,
      saturation,
      contrast,
      lut,
      lutStrength,
    });
  }
  render(frame, input, output) {
    const u = this.#pass.u;
    const size = this.lut?.image?.height ?? 0;
    if (this.lut && (!Number.isInteger(size) || size < 2 || this.lut.image.width !== size * size))
      throw Error('Expected an N² by N linear color LUT');
    u.optics.value.set(
      finite(this.acesMix, 0, 1, 'ACES mix'),
      this.dirtMap ? finite(this.dirtStrength, 0, 10, 'lens dirt strength') : 0,
      finite(this.streak, 0, 10, 'streak'),
      finite(this.sharpen, 0, 2, 'sharpen'),
    );
    u.texelSize.value.set(1 / frame.width, 1 / frame.height);
    u.dirtMap.value = this.dirtMap ?? input.texture;
    u.lutSize.value = size;
    u.lookupMap.value = this.lut ?? input.texture;
    u.depthTex.value = frame.depth ?? input.texture;
    u.sunUV.value = this.sunUV;
    u.balance.value = this.balance;
    u.shadows.value = this.shadows;
    u.highlights.value = this.highlights;
    u.lens.value.set(
      finite(this.aberration, 0, 1, 'aberration'),
      finite(this.flare, 0, 100, 'flare'),
      finite(this.vignette, 0, 2, 'vignette'),
      finite(this.grain, 0, 1, 'grain'),
    );
    u.grade.value.set(
      finite(this.exposure, 0, 100, 'exposure'),
      finite(this.saturation, 0, 10, 'saturation'),
      finite(this.contrast, 0, 10, 'contrast'),
      finite(this.lutStrength, 0, 1, 'LUT strength'),
    );
    u.clockTime.value = this.#time = (this.#time + frame.delta) % 100;
    this.#pass.draw(frame, input.texture, output);
  }
  dispose() {
    this.#pass.dispose();
  }
}

// Independent camera, depth and lighting. Alpha is derived from opaque
// coverage, so black objects and HDR highlights survive the composite.
export class CameraLayerPass extends CameraEffect {
  #target = buffer(true);
  #pass = new Filter(
    `
uniform sampler2D layerMap;
void main(){
 vec4 layer=texture2D(layerMap,vUv);
 vec4 src=texture2D(imageMap,vUv);
 gl_FragColor=vec4(mix(src.rgb,layer.rgb,1.-step(65500.,layer.a)),src.a);
}`,
    { layerMap: null },
  );
  constructor(scene, camera) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.#target.depthBuffer = true;
    this.#target.tideCameraOutput = 'color-depth';
    this.#target.opaqueOnly = true;
  }
  render(frame, input, output) {
    this.#target.setSize(frame.width, frame.height);
    frame.renderer.setRenderTarget(this.#target);
    frame.renderer.render(this.scene, this.camera);
    this.#pass.u.layerMap.value = this.#target.texture;
    this.#pass.draw(frame, input.texture, output);
  }
  dispose() {
    this.#target.dispose();
    this.#pass.dispose();
  }
}

// Pack six GPU camera views into an octahedral HDR map. Every face shares
// a 90-degree projection. No CPU sampling, canvas or pixel conversion.
export class ReflectionProbe {
  #face;
  #camera;
  #map;
  #pack = new Filter(
    `
uniform sampler2D nx,py,ny,pz,nz;
void main(){
 vec2 q=vUv*2.-1.;
 vec3 dir=vec3(q,1.-abs(q.x)-abs(q.y));
 dir.xy-=sign(dir.xy)*max(0.,-dir.z);
 vec3 a=abs(dir);
 vec2 uv;
 vec3 rgb;
 if(a.x>=max(a.y,a.z)){
  uv=vec2(sign(dir.x)*dir.z,dir.y)*.5/a.x+.5;
  rgb=dir.x>0.?texture2D(imageMap,uv).rgb:texture2D(nx,uv).rgb;
 }else if(a.y>=a.z){
  uv=vec2(dir.x,-sign(dir.y)*dir.z)*.5/a.y+.5;
  rgb=dir.y>0.?texture2D(py,uv).rgb:texture2D(ny,uv).rgb;
 }else{
  uv=vec2(-sign(dir.z)*dir.x,dir.y)*.5/a.z+.5;
  rgb=dir.z>0.?texture2D(pz,uv).rgb:texture2D(nz,uv).rgb;
 }
 gl_FragColor=vec4(rgb,1.);
}`,
    { nx: null, py: null, ny: null, pz: null, nz: null },
  );
  needsUpdate = true;
  #owner;
  #source;
  #captured = new Vector3();
  ensure(renderer, scene) {
    if (
      this.needsUpdate ||
      this.#owner !== renderer ||
      this.#source !== scene ||
      !this.#captured.equals(this.position)
    )
      this.capture(renderer, scene);
  }
  constructor({
    position = new Vector3(),
    halfSize = new Vector3(5, 5, 5),
    blend = 1,
    size = 128,
    near = 0.1,
    far = 200,
  } = {}) {
    if (
      !Number.isInteger(size) ||
      size < 4 ||
      size > 1024 ||
      !(near > 0 && far > near && Number.isFinite(far)) ||
      !halfSize.toArray().every((n) => Number.isFinite(n) && n > 0)
    )
      throw RangeError('Invalid probe bounds');
    this.position = position.clone();
    this.halfSize = halfSize.clone();
    this.blend = finite(blend, 0.0001, 65504, 'probe blend');
    this.#camera = new PerspectiveCamera(90, 1, near, far);
    this.#face = Array.from(
      { length: 6 },
      () => new WebGLRenderTarget(size, size, { type: HalfFloatType }),
    );
    this.#map = buffer();
    this.#map.setSize(size * 2, size * 2);
    this.#map.texture.generateMipmaps = true;
    this.#map.texture.minFilter = LinearMipmapLinearFilter;
  }
  get texture() {
    return this.#map.texture;
  }
  capture(renderer, scene) {
    const c = this.#camera,
      prior = renderer.getRenderTarget();
    this.needsUpdate = true;
    try {
      c.position.copy(this.position);
      const axis = new Vector3();
      for (let i = 0; i < 6; i++) {
        axis.set(0, 0, 0).setComponent(i >> 1, i % 2 ? -1 : 1);
        if (axis.y) c.up.set(0, 0, -axis.y);
        else c.up.set(0, 1, 0);
        c.lookAt(axis.add(this.position));
        renderer.setRenderTarget(this.#face[i]);
        renderer.render(scene, c);
      }
      ['nx', 'py', 'ny', 'pz', 'nz'].forEach(
        (key, i) => (this.#pack.u[key].value = this.#face[i + 1].texture),
      );
      this.#pack.draw({ renderer, screen: c }, this.#face[0].texture, this.#map);
      this.#owner = renderer;
      this.#source = scene;
      this.#captured.copy(this.position);
      this.needsUpdate = false;
    } finally {
      renderer.setRenderTarget(prior);
    }
  }
  dispose() {
    for (const t of this.#face) t.dispose();
    this.#map.dispose();
    this.#pack.dispose();
    this.#owner = this.#source = undefined;
    this.needsUpdate = true;
  }
}

// Box-projected local specular. Normalize overlap weights before adding
// reflected radiance, and keep the original illumination outside every box.
export class LocalProbePass extends CameraEffect {
  needsDepth = true;
  needsSurface = true;
  #pass;
  constructor(probes, { strength = 1 } = {}) {
    super();
    if (
      !Array.isArray(probes) ||
      !probes.length ||
      probes.length > 5 ||
      probes.some((p) => !(p instanceof ReflectionProbe))
    )
      throw RangeError('Expected one to five ReflectionProbes');
    this.probes = Object.freeze([...probes]);
    this.strength = strength;
    const uniforms = {
      viewWorld: null,
      depthTex: null,
      materialTex: null,
      projectionData: new Vector4(),
      gain: 1,
    };
    let declarations = '',
      body = '';
    for (let i = 0; i < probes.length; i++) {
      uniforms['probe' + i] = null;
      uniforms['center' + i] = null;
      uniforms['extent' + i] = new Vector4();
      declarations +=
        'uniform sampler2D probe' +
        i +
        '; uniform vec3 center' +
        i +
        '; uniform vec4 extent' +
        i +
        ';\n';
      body += `{
       vec3 local=p-center${i};
       vec3 bounds=extent${i}.xyz;
       vec3 margin=bounds-abs(local);
       float w=smoothstep(0.,extent${i}.w,min(margin.x,min(margin.y,margin.z)));
       vec3 t=(sign(ray)*bounds-local)/ray;
       vec3 hit=local+ray*min(t.x,min(t.y,t.z));
       vec2 uv=octa(hit);
       sum+=w*textureLod(probe${i},uv,m.a*6.).rgb;
       weight+=w;
      }`;
    }
    this.#pass = new Filter(
      declarations +
        `
uniform mat4 viewWorld;
uniform vec4 projectionData;
uniform sampler2D depthTex,materialTex;
uniform float gain;
vec2 octa(vec3 p){
 p/=max(.000001,abs(p.x)+abs(p.y)+abs(p.z));
 if(p.z<0.)p.xy=(1.-abs(p.yx))*mix(vec2(-1.),vec2(1.),step(vec2(0.),p.xy));
 return p.xy*.5+.5;
}
void main(){
 vec4 src=texture2D(imageMap,vUv),m=texture2D(materialTex,vUv);
 vec4 depth=texture2D(depthTex,vUv);
 vec2 q=m.xy*2.-1.;
 vec3 n=vec3(q,1.-abs(q.x)-abs(q.y));
 n.xy-=sign(n.xy)*max(0.,-n.z);
 n=normalize(n);
 vec3 v=vec3((vUv*2.-1.+projectionData.zw)/projectionData.xy,-1.);
 vec3 p=(viewWorld*vec4(v*depth.a,1.)).xyz;
 vec3 ray=mat3(viewWorld)*reflect(normalize(v),n);
 ray=mix(vec3(-1.),vec3(1.),step(vec3(0.),ray))*max(abs(ray),vec3(.00001));
 vec3 sum=vec3(0.);float weight=0.;
 ` +
        body +
        `
 float f=pow(1.-clamp(dot(-normalize(v),n),0.,1.),5.);
 vec3 spec=mix(vec3(.04+.96*f),depth.rgb,m.b);
 gl_FragColor=vec4(src.rgb+sum/max(1.,weight)*spec*gain*(1.-m.a*.8),src.a);
}`,
      uniforms,
    );
  }
  render(frame, input, output) {
    const u = this.#pass.u,
      m = frame.camera.projectionMatrix.elements;
    u.projectionData.value.set(m[0], m[5], m[8], m[9]);
    u.gain.value = finite(this.strength, 0, 100, 'probe gain');
    u.viewWorld.value = frame.camera.matrixWorld;
    u.materialTex.value = frame.normalMaterial;
    u.depthTex.value = frame.depth;
    this.probes.forEach((p, i) => {
      p.ensure(frame.renderer, frame.scene);
      u['probe' + i].value = p.texture;
      u['center' + i].value = p.position;
      u['extent' + i].value.set(p.halfSize.x, p.halfSize.y, p.halfSize.z, p.blend);
    });
    this.#pass.draw(frame, input.texture, output);
  }
  dispose() {
    this.#pass.dispose();
  }
}
