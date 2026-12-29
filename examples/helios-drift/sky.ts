import * as T from '@tide3d/three';

// Infinite horizon: a camera-centred dome, ray/ellipsoid shading for the
// planet and a second plane intersection for its near and far ring arcs.
const fragment = `
varying vec3 vRay;
uniform float uTime;
float hash(vec2 p){
 vec3 c=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
 c+=dot(c,c.yzx+33.33);
 return fract((c.x+c.y)*c.z);
}
float valueNoise(vec2 p){
 vec2 i=floor(p);
 vec2 f=fract(p);
 f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
  mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
}
float billows(vec2 v){
 float t=0.;
 float k=.55;
 for(int i=0;i<5;i++){
   t+=k*valueNoise(v);
   v=vec2(v.x-v.y*.5,v.x*.5+v.y)*1.92+vec2(91.,14.);
   k*=.48;
 }
 return t;
}
float stellar(vec2 uv){
 vec2 id=floor(uv);
 float s=hash(id);
 vec2 p=fract(uv)-.5;
 return smoothstep(.954,1.,s)*exp(-45.*dot(p,p));
}
void main(){
 vec3 ray=normalize(vRay);
 vec3 sun=normalize(vec3(-.323,.096,-1.));
 float y=ray.y;
 vec2 sp=ray.xy/max(.001,abs(ray.z)+.017);
 float sd=length(ray-sun);
 float warm=exp(-sd*2.4);
 vec3 horizon=mix(vec3(.096,.09,.21),vec3(1.9,.42,.15),warm);
 vec3 night=vec3(.001,.008,.042);
 vec3 twilight=mix(vec3(.016,.062,.20),vec3(.131,.042,.197),warm);
 vec3 sky=mix(horizon,twilight,smoothstep(-.025,.32,y));
 sky=mix(sky,night,smoothstep(.12,.48,y));
 float mist=billows(sp*vec2(5.,8.)+vec2(.004*uTime,1.));
 sky+=vec3(.035,.064,.16)*mist*mist;
 sky+=vec3(.8,1.,1.25)*smoothstep(.14,.43,y)
   *(stellar(sp*81.)+stellar(sp*146.)*.5);
 // Smaller inner moon.
 float moonD=length(ray-normalize(vec3(-.448,.342,-1.)));
 sky+=vec3(.28,.147,.224)*(1.-smoothstep(.03,.032,moonD));
 // Ringed giant with zonal storms, a sunward crescent and atmospheric limb.
 vec3 center=normalize(vec3(.358,.252,-1.))*4.;
 vec3 axis=normalize(vec3(-.338,1.,.367));
 float radius=.924;
 float along=dot(center,ray);
 float d=length(ray*along-center);
 float hit=1000.;
 float limb=exp(-abs(d-radius)*8.)*step(0.,along);
 vec3 giant=vec3(.011,.008,.055);
 if(d<radius && along>0.){
   hit=along-sqrt(max(0.,radius*radius-d*d));
   vec3 n=(ray*hit-center)/radius;
   float latitude=dot(n,axis);
   float a=latitude+.047*billows(n.xy*5.+vec2(n.z*4.+uTime*.005,0.));
   float bands=billows(vec2(.85*n.x+uTime*.003,21.*a));
   float stripes=sin(116.*a)*.09+sin(34.*a)*.09;
   vec3 color=mix(vec3(.23,.08,.21),vec3(1.18,.61,.32),smoothstep(.27,.77,bands+stripes));
   float phase=max(dot(n,normalize(vec3(-.93,.1,.34))),0.);
   giant+=color*phase*1.6;
   giant+=vec3(.19,.125,.42)*bands*.19;
   giant+=vec3(1.4,.75,.52)*pow(1.-clamp(dot(n,-ray),0.,1.),3.)*(.24+phase);
   sky=mix(sky,giant,smoothstep(.01,.3,y)*.93);
 }
 sky+=limb*vec3(.17,.06,.26);
 // Occlude the distant part of the annulus where the planet is in front.
 float denom=dot(ray,axis);
 if(denom<-.0001){
   float plane=dot(center,axis)/denom;
   vec3 p=plane*ray-center;
   float r=length(p);
   if(plane<hit && r>1.24 && r<2.24){
     float lines=.70+.14*sin(123.*r)+.09*sin(61.*r);
     float belt=(smoothstep(1.24,1.64,r)*(1.-smoothstep(1.86,2.08,r))*.86
       +.52*step(2.11,r)*(1.-smoothstep(2.12,2.15,r))+.33*step(2.215,r));
     belt*=1.-.9*step(1.78,r)*step(r,1.817);
     vec3 ice=mix(vec3(.25,.18,.39),vec3(1.8,.84,.53),smoothstep(-1.,.54,-p.x));
     sky=mix(sky,ice,belt*lines);
   }
 }
 // Wisps cross in front of the planet.
 float wisps=smoothstep(.55,.83,billows(sp*vec2(3.5,20.)+vec2(2.+uTime*.008,4.)));
 sky=mix(sky,horizon*1.18,wisps*.65*(1.-smoothstep(.05,.36,y)));
 vec3 amber=vec3(1.,.54,.22);
 sky+=amber*(1.4*exp(-sd*25.)+.55*exp(-sd*5.));
 sky+=vec3(5.,4.,2.)*(1.-smoothstep(.039,.042,sd));
 if(y<0.){
  vec2 ocean=ray.xz/(-y+.013)+cameraPosition.xz*.016;
  float h=billows(ocean*.75+vec2(.034*uTime,0.));
  float foam=smoothstep(.25,.80,h);
  vec3 deep=mix(vec3(.049,.034,.138),vec3(.39,.125,.242),warm);
  vec3 cloud=mix(deep,horizon*vec3(1.38,1.07,.95),foam);
  sky=mix(sky,cloud,smoothstep(.0,.29,-y));
 }
 gl_FragColor=vec4(sky,1.);
}`;

export function sky(scene: T.Scene, clock: { value: number }) {
  const dome = new T.Mesh(
    new T.SphereGeometry(910, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      uniforms: { uTime: clock },
      vertexShader: `varying vec3 vRay;
   void main(){
     vRay=position;
     gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
   }`,
      fragmentShader: fragment,
    }),
  );
  dome.frustumCulled = false;
  scene.add(dome);
  return dome;
}
