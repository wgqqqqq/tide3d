import * as T from '@tide3d/three';
import eclipse from './eclipse.js';
import warp from './slipstream.js';
import { nacre } from './nacre.js';

const common = `
varying vec2 filmUV;
uniform float clockTime;
uniform vec2 viewportSize;
uniform vec2 steer;

mat2 spin(float angle) {
  float c=cos(angle), s=sin(angle);
  return mat2(c,s,-s,c);
}
float hash21(vec2 p) {
  vec3 p3=fract(p.xyx*vec3(0.1031,0.1030,0.0973));
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise2(vec2 p) {
  vec2 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1,0)),f.x),
             mix(hash21(i+vec2(0,1)),hash21(i+1.),f.x),f.y);
}
float mist(vec2 p) {
  mat2 m=mat2(1.63,1.27,-1.27,1.63);
  float sum=0., amp=.5;
  for(int i=0;i<6;i++){
    sum+=amp*noise2(p);
    p=m*p+9.4;
    amp*=.5;
  }
  return sum;
}
float bell(float x) { return exp(-x*x); }
vec3 finishFilm(vec3 c) {
  vec2 q=filmUV-.5;
  c *= 1.-1.32*dot(q,q);
  c = max(c,vec3(0.));
  c = (c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  return pow(c,vec3(.4545))+(hash21(filmUV*viewportSize)-.5)*.024;
}
vec2 filmPos(){
  return (filmUV-.5)*viewportSize/min(viewportSize.y,viewportSize.x*1.25);
}
`;

function landscape(shader) {
  const scene = new T.Scene();
  const uniforms = {
    clockTime: { value: 0 },
    viewportSize: { value: new T.Vector2() },
    steer: { value: new T.Vector2() },
  };
  const material = new T.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    vertexShader: `varying vec2 filmUV;
      void main(){filmUV=uv; gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: common + shader,
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const camera = new T.PerspectiveCamera(45, 1, 0.1, 10);
  camera.position.z = 2;
  return (renderer, t, x, y) => {
    uniforms.clockTime.value = t;
    uniforms.steer.value.set(x, y);
    renderer.getDrawingBufferSize(uniforms.viewportSize.value);
    renderer.render(scene, camera);
  };
}

export function createReel(renderer) {
  const shots = [landscape(eclipse), landscape(warp), nacre()];
  return (chapter, time, x = 0, y = 0) => {
    renderer.toneMapping = chapter === 2 ? T.ACESFilmicToneMapping : T.NoToneMapping;
    shots[chapter](renderer, time, x, y);
  };
}
