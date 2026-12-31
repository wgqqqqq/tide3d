import * as T from '@tide3d/three';

// Long wind-sheared cloud banks, sunset through a break in the clouds.
const sky = `
varying vec3 dir;
uniform float clock;
uniform float duskAmount;
float rand(vec2 p) {
  vec3 a=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  a+=dot(a,a.yzx+33.33);
  return fract((a.x+a.y)*a.z);
}
float noise(vec2 p) {
  vec2 q=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(rand(q),rand(q+vec2(1.,0.)),f.x),
             mix(rand(q+vec2(0.,1.)),rand(q+1.),f.x),f.y);
}
float cloud(vec2 p) {
  float n=0.,a=.52;
  for(int i=0;i<6;i++){
    n+=a*noise(p);
    p=vec2(p.x*1.72-p.y*1.14,p.y*1.72+p.x*1.14)+vec2(7.9,23.6);
    a*=.51;
  }
  return n;
}
void main(){
  vec3 v=normalize(dir);
  vec3 sun=normalize(vec3( .209,.151,-1.));
  float d=length(v-sun);
  float h=max(v.y,0.);
  vec3 base=mix(vec3(1.65,.67,.22),vec3(.054,.157,.237),smoothstep(.00,.4,h));
  vec2 p=v.xz*vec2(1.45,2.27)/(h+.09)+vec2(clock*.009,3.5);
  float n=cloud(p+cloud(p*.47)*.67);
  float mask=smoothstep(.32,.66,n+.11*h)*smoothstep(.018,.245,h);
  vec3 dusk=mix(vec3(.72,.36,.18),vec3(.012,.031,.056),smoothstep(.35,.75,n+h*.24));
  vec3 c=mix(base,dusk,mask);
  c+=vec3(1.,.42,.13)*(.086/(d+.032)+.68*exp(-d*6.))*(1.-mask*.8);
  c+=vec3(8.,4.1,1.65)*(1.-smoothstep(.016,.018,d))*(1.-mask*.84);
  c+=vec3(1.,.42,.16)*.55*exp(-d*8.)*smoothstep(.1,.38,mask)*(1.-mask);
  c=mix(c,vec3(.32,.26,.24),smoothstep(.0,.1,-v.y));
  float cirrus=cloud(vec2(v.x*14.,v.y*51.)+vec2(.03*clock,0.));
  c=mix(c,vec3(.25,.205,.156)+.25*c,smoothstep(.44,.75,cirrus)*(1.-smoothstep(.1,.32,h))*.86);
  c+=vec3(.9,.33,.085)*.33*exp(-d*6.)*cloud(p*1.9);
  gl_FragColor=vec4(mix(c,vec3(.024,.063,.133)+c*vec3(.185,.157,.22),duskAmount),1.);
}`;
export function atmosphere(scene: T.Scene) {
  const duskAmount = { value: 0 };
  const clock = { value: 0 };
  const dome = new T.Mesh(
    new T.SphereGeometry(970, 32, 20),
    new T.ShaderMaterial({
      vertexShader: `varying vec3 dir;
    void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: sky,
      uniforms: { clock, duskAmount },
      side: T.BackSide,
      depthWrite: false,
    }),
  );
  dome.frustumCulled = false;
  scene.add(dome);
  return (p: T.Vector3, t: number, dusk: number) => {
    dome.position.copy(p);
    clock.value = t;
    duskAmount.value = dusk;
  };
}
