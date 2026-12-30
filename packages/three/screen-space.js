// Lower the opaque reflection subgraph to a packed view-normal/material pass,
// a linear depth pass, and a current-frame screen-space ray march.
import {
  ACESFilmicToneMapping,
  HalfFloatType,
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
import { NodeExpression, uniform } from './node-expressions.js';

const node = (op, ...args) => new NodeExpression(op, args);
export const normalView = node('normalView'),
  roughness = node('roughness'),
  metalness = node('metalness'),
  velocity = node('velocity'),
  velocityViewZ = node('velocityViewZ'),
  screenUV = node('screenUV');
export const packNormalToOctahedral = (n) => node('octEncode', n);
export const unpackOctahedralToNormal = (n) => node('octDecode', n);
export const packNormalToRGB = (n) => node('normalRGB', n);
export const colorSpaceToWorking = (n, space) => node('toWorking', n, space);
export const sample = (fn) => fn(screenUV);
export const mrt = (channels) => ({ isMRT: true, channels });
export const reprojectedBeauty = (beauty, pre) => node('reprojection', beauty, pre);
export const builtinIndirectSpecularContext = (reflection) => node('indirectSpecular', reflection);
export const smaa = (source) => node('edgeAA', source);

class ReflectionTexture extends NodeExpression {
  constructor(effect, blur) {
    super('reflection', [], effect);
    this.blur = blur;
  }
  sample(uv) {
    if (uv !== screenUV) throw Error('Screen reflections require screenUV');
    return this;
  }
  get aaa() {
    return node('aaa', this);
  }
}

export function ssr(input, depth, normal, options = {}) {
  const [beauty, pre] = input?.op === 'reprojection' ? input.args : [input, input];
  if (
    !beauty?.isScenePass ||
    !pre?.isScenePass ||
    beauty.camera !== pre.camera ||
    beauty.scene !== pre.scene
  )
    throw Error('SSR requires color and surface data from the same scene and camera');
  if (pre === beauty && (depth || normal || Object.keys(options).length || beauty.outputs))
    throw Error('Use a separate packed normal pass for custom SSR inputs');
  if (pre !== beauty) {
    const channels = pre.outputs?.channels;
    const mr = options.metalnessNode?.args?.[0];
    const normalRead = normal?.args?.[0]?.args?.[0];
    if (
      !channels ||
      channels.output?.op !== 'octEncode' ||
      channels.output.args[0] !== normalView ||
      depth?.pass !== pre ||
      depth.value !== 'depth' ||
      normal?.op !== 'octDecode' ||
      normal.args[0]?.op !== 'xy' ||
      normalRead?.op !== 'sample' ||
      normalRead.args[0]?.pass !== pre ||
      normalRead.args[0].value !== 'output' ||
      normalRead.args[1] !== screenUV ||
      options.metalnessNode?.op !== 'r' ||
      channels[mr?.value]?.op !== 'vec2' ||
      Object.keys(options).some((k) => !['camera', 'metalnessNode', 'binaryRefine'].includes(k)) ||
      Object.entries(channels).some(
        ([k, n]) =>
          k !== 'output' &&
          k !== mr?.value &&
          !(n?.op === 'vec3' && n.args[0] === velocity && n.args[1] === velocityViewZ),
      ) ||
      options.camera !== pre.camera ||
      mr?.pass !== pre ||
      channels[mr.value]?.args[0] !== metalness ||
      channels[mr.value]?.args[1] !== roughness
    )
      throw Error(
        'Expected an oct-encoded normal prepass with depth and packed metalness/roughness',
      );
  }
  const effect = node('ssr', beauty);
  return Object.assign(effect, {
    quality: uniform(0.5),
    intensity: uniform(1),
    maxDistance: uniform(1),
    thickness: uniform(0.03),
    blurQuality: 1,
    binaryRefine: !!options.binaryRefine,
    getTextureNode: () => new ReflectionTexture(effect, false),
    getBlurredTextureNode: (width = roughness) => {
      if (
        width !== roughness &&
        (width?.op !== 'g' ||
          width.args[0]?.pass !== pre ||
          width.args[0] !== options.metalnessNode?.args[0])
      )
        throw Error('Unsupported SSR blur input');
      return new ReflectionTexture(effect, true);
    },
  });
}

export function reflectionGraph(output) {
  const aa = output?.op === 'edgeAA';
  const source = aa ? output.args[0] : output;
  if (source?.op === 'passTexture' && source.value !== 'output')
    throw Error('Only scene color can be displayed directly');
  const ctx = (source?.pass ?? source)?.contextNode;
  let n = ctx?.op === 'indirectSpecular' ? ctx.args[0] : source;
  let blur = 1,
    mode = 0;
  if (n?.op === 'mix') {
    const [a, b, f] = n.args;
    if (!a?.value || a.value !== b?.value || a.blur || !b.blur || !Number.isFinite(f.value))
      throw Error('Expected a blend of raw and filtered SSR from the same pass');
    blur = f.value;
    n = a;
  } else if (n?.op === 'vec4' && ['rgb', 'aaa'].includes(n.args[0]?.op)) {
    mode = n.args[0].op === 'aaa' ? 2 : 1;
    n = n.args[0].args[0];
    if (n?.op !== 'reflection') throw Error('Unsupported reflection debug view');
    blur = +n.blur;
  } else if (n?.op === 'reflection') blur = +n.blur;
  const effect = n?.op === 'reflection' ? n.value : n;
  if (effect?.op !== 'ssr') {
    if ((source?.pass ?? source)?.outputs)
      throw Error('Packed attachments require a supported screen-space effect');
    if (ctx || aa) throw Error('Unsupported indirect specular or antialiasing input');
    const pass = source?.pass ?? source;
    if (pass?.isScenePass && pass.scene.backgroundNode?.op === 'mix') {
      const disabled = ssr(pass);
      disabled.intensity.value = 0;
      return { effect: disabled, beauty: pass, blur: 0, aa: false, mode: 0 };
    }
    return null;
  }
  const beauty = effect.args[0];
  if (ctx && beauty !== (source?.pass ?? source))
    throw Error('SSR cannot sample another scene pass');
  return { effect, beauty, blur, aa, mode };
}

const inputs = `
varying vec2 vUv;
uniform sampler2D sceneMap;
uniform sampler2D depthMap;
uniform sampler2D materialMap;
uniform vec2 focal;
uniform float cameraNear;
uniform vec2 pixelSize;
uniform vec4 controls;
uniform vec4 composite;
uniform vec2 outputMode;
uniform vec3 bgInner;
uniform vec3 bgOuter;
uniform vec2 radial;
vec3 unpackOct(vec2 xy){
 vec2 f=xy*2.-1.;
 vec3 v=vec3(f,1.-abs(f.x)-abs(f.y));
 v.xy+=mix(vec2(1.),vec2(-1.),step(vec2(0.),f))*max(-v.z,0.);
 return normalize(v);
}
vec2 projectRay(vec3 p){return 0.5+0.5*focal*p.xy/max(0.0001,-p.z);}
vec3 display(vec3 x){
 if(outputMode.x<0.)return x;
 mat3 a=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777);
 mat3 b=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
 vec3 v=a*(x*(outputMode.x/0.6));
 return clamp(b*((v*(v+.0245786)-.000090537)/(v*(.983729*v+.432951)+.238081)),0.,1.);
}
vec3 sourceAt(vec2 uv){
 float z=texture2D(depthMap,uv).a;
 if(radial.y>0. && z>65500.)return mix(bgInner,bgOuter,(length(uv-.5)-radial.x)*radial.y);
 return texture2D(sceneMap,uv).rgb;
}
`;
const trace =
  inputs +
  `
void main(){
 float z=texture2D(depthMap,vUv).a;
 vec4 mr=texture2D(materialMap,vUv);
 vec3 N=unpackOct(mr.xy);
 vec3 P=vec3((2.*vUv-1.)/focal,-1.)*z;
 vec3 R=reflect(normalize(P),N);

 float incidence=max(dot(-normalize(P),N),.01);
 float range=controls.z;
 float thickness=controls.w;
 float weight=0.;
 vec2 hit=vUv;
 if(z<65500.&&mr.b>.001&&controls.y>0.&&range>0.){
   // Uniform pixel spacing with a perspective-correct view-space distance.
   float reach=range/incidence;
   if(R.z>0.) reach=min(reach,(z-cameraNear)/R.z);
   vec3 end=P+R*reach;
   vec2 dir=projectRay(end)-vUv;
   vec2 limit=mix(vUv,1.-vUv,step(vec2(0.),dir))/max(abs(dir),vec2(.000001));
   float fraction=min(1.,min(limit.x,limit.y));
   vec2 pixels=abs(dir*fraction/pixelSize);
   float steps=clamp(floor(max(pixels.x,pixels.y)*controls.x),1.,256.);
   float prev=0.;
   for(int i=1;i<=256;i++){
     if(float(i)>steps)break;
     float s=fraction*float(i)/steps;
     float d=reach*s*z/max(.0001,mix(-end.z,z,s));
     vec3 p=P+d*R;
     vec2 q=projectRay(p);
     if(p.z>=0. || min(q.x,q.y)<0. || max(q.x,q.y)>1.)break;
     float delta=-p.z-texture2D(depthMap,q).a;
     float upper=d;
     if(delta>=0. && length((q-vUv)/pixelSize)>1.5){
       if(composite.y>0.5 && prev>0.){
         vec3 front=P+prev*R;
         if(-front.z<texture2D(depthMap,projectRay(front)).a){
           for(int j=0;j<5;j++){
             float mid=(prev+d)*0.5;
             vec3 pt=P+mid*R;
             if(-pt.z<texture2D(depthMap,projectRay(pt)).a)prev=mid;
             else d=mid;
           }
         }
       }
       q=projectRay(P+R*d);
       vec3 samplePos=vec3((2.*q-1.)/focal,-1.)*texture2D(depthMap,q).a;
       float gap=length(cross(R,samplePos-P));
       if(gap>=max(thickness,z*pixelSize.y*2.)||length((q-vUv)/pixelSize)<=1.5||
          dot(R,unpackOct(texture2D(materialMap,q).xy))>=0.){
          prev=upper;
          continue;
       }
       hit=q;
       vec2 fade=min(hit,1.-hit);
       float ratio=clamp(1.-dot(samplePos-P,N)/range,0.,1.);
       weight=smoothstep(0.,.06,min(fade.x,fade.y))*ratio*ratio;
       break;
     }
     prev=d;
   }
 }
 gl_FragColor=vec4(sourceAt(hit)*weight,weight);
}`;

// Filter premultiplied radiance and coverage together in the receiver plane.
// Filtering beauty at the hit alone leaves hard edges around missed rays.
const resolve =
  inputs +
  `
uniform sampler2D reflectionMap;
void main(){
 vec4 mr=texture2D(materialMap,vUv);
 float rough=mr.a;
 vec4 reflected=texture2D(reflectionMap,vUv);
 if(mr.b>0.&&composite.x>0.&&rough>.001){
    float radius=rough*rough*composite.x*min(24.,.04/pixelSize.y);
    float count=8.*composite.w;
    float norm=1.;
    for(int i=1;i<=24;i++){
      if(float(i)>count)break;
      float a=2.3999632*float(i);
      float dist=float(i)/count;
      vec2 q=vUv+vec2(cos(a),sin(a))*sqrt(dist)*pixelSize*radius;
      float w=exp(-2.*dist);
      reflected+=texture2D(reflectionMap,q)*w;
      norm+=w;
    }
    reflected/=norm;
 }
 vec3 base=sourceAt(vUv);
 if(composite.z>0.){
   vec3 h=sourceAt(vUv+vec2(pixelSize.x,0.))+sourceAt(vUv-vec2(pixelSize.x,0.));
   vec3 v=sourceAt(vUv+vec2(0.,pixelSize.y))+sourceAt(vUv-vec2(0.,pixelSize.y));
   float edge=length(h+v-4.*base);
   base=mix(base,.25*(h+v),.35*smoothstep(.06,.5,edge));
 }
 float strength=texture2D(depthMap,vUv).a<65500.?mr.b*controls.y:0.;
 float coverage=reflected.a*strength;
 vec3 tint=texture2D(depthMap,vUv).rgb;
 vec3 shaded=base*(1.-coverage)+reflected.rgb*tint*strength;
 if(outputMode.y==1.)shaded=reflected.rgb*strength;
 gl_FragColor=vec4(display(shaded),1.);
 #include <colorspace_fragment>
 if(outputMode.y==2.)gl_FragColor=vec4(vec3(coverage),1.);
}`;

export class ReflectionTargets {
  size = new Vector2();
  screen = new Scene();
  camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  constructor() {
    const hdr = () => new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    this.beauty = hdr();
    this.depth = hdr();
    this.surface = hdr();
    this.radiance = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
    for (const t of [this.depth, this.surface]) {
      t.texture.minFilter = t.texture.magFilter = NearestFilter;
      t.opaqueOnly = true;
    }
    this.depth.isReflectanceDepthPass =
      this.depth.isLinearDepthPass =
      this.surface.isSurfacePass =
        true;
    const params = {
      sceneMap: this.beauty.texture,
      depthMap: this.depth.texture,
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
    this.traceMaterial = material(trace, params);
    this.material = material(resolve, { ...params, reflectionMap: this.radiance.texture });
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
  draw(renderer, { effect, beauty, blur, aa, mode }) {
    const { scene, camera } = beauty;
    const p = this.params;
    const { x: w, y: h } = renderer.getDrawingBufferSize(this.size);
    if (!w || !h) return;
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
    if (![NoToneMapping, ACESFilmicToneMapping].includes(renderer.toneMapping))
      throw Error('SSR supports no tone mapping or ACES');
    const bg = scene.backgroundNode;
    const gradient = bg?.op === 'mix';
    p.radial.set(0, 0);
    if (gradient) {
      const [inner, outer, t] = bg.args;
      const [dist, low, high, a, b] = t.args;
      if (
        !inner.value?.isColor ||
        !outer.value?.isColor ||
        t.op !== 'remap' ||
        dist?.op !== 'distance' ||
        dist.args[0] !== screenUV ||
        dist.args[1].value !== 0.5 ||
        !(high?.value > low?.value) ||
        a?.value !== 0 ||
        b?.value !== 1 ||
        scene.background?.isTexture
      )
        throw Error('Expected a radial screen-space color gradient');
      p.radial.set(low.value, 1 / (high.value - low.value));
      p.bgInner.fromArray(inner.value.toArray());
      p.bgOuter.fromArray(outer.value.toArray());
    }
    p.focal.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);
    this.traceMaterial.uniforms.cameraNear.value = camera.near;
    p.pixelSize.set(1 / w, 1 / h);
    p.controls.set(q, gain, range, thickness);
    p.composite.set(blur, +effect.binaryRefine, +aa, effect.blurQuality);
    p.outputMode.set(
      renderer.toneMapping === ACESFilmicToneMapping ? renderer.toneMappingExposure : -1,
      mode,
    );
    const prior = renderer.getRenderTarget();
    try {
      for (const target of [this.surface, this.depth, this.beauty]) {
        target.setSize(w, h);
        target.shadeBackground = gradient;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
      }
      this.radiance.setSize(w, h);
      renderer.setRenderTarget(this.radiance);
      renderer.render(this.rays, this.camera);
      renderer.setRenderTarget(null);
      renderer.render(this.screen, this.camera);
    } finally {
      renderer.setRenderTarget(prior);
    }
  }
  dispose() {
    this.traceMaterial.dispose();
    this.radiance.dispose();
    this.surface.dispose();
    this.depth.dispose();
    this.beauty.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
