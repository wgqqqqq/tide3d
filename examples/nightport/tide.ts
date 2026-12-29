import * as T from '@tide3d/three';
import { Bloom } from '@tide3d/engine';

const noise = `
float hash(vec2 p){
 vec3 c=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
 c+=dot(c,c.yzx+33.33);
 return fract((c.x+c.y)*c.z);
}
float waves(vec2 p){
 vec2 i=floor(p), f=fract(p);
 f=f*f*(3.-2.*f);
 return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
            mix(hash(i+vec2(0.,1.)),hash(i+1.),f.x),f.y);
}`;

export function harborSky(scene: T.Scene, clock: { value: number }) {
  const sky = new T.Mesh(
    new T.SphereGeometry(390, 32, 20),
    new T.ShaderMaterial({
      side: T.BackSide,
      uniforms: { t: clock },
      vertexShader: `varying vec3 ray;
    void main(){ray=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader:
        noise +
        `
    uniform float t; varying vec3 ray;
    void main(){
     vec3 p=normalize(ray);
     vec2 q=p.xy/max(.25,abs(p.z));
     float h=max(0.,p.y);
     vec3 sky=mix(vec3(.41,.075,.115),vec3(.032,.069,.21),smoothstep(-.04,.2,h));
     sky=mix(sky,vec3(.001,.004,.048),smoothstep(.1,.47,h));
     vec2 stars=q*115.;
     sky+=smoothstep(.986,1.,hash(floor(stars)))*(1.-smoothstep(0.,.24,length(fract(stars)-.5)))*smoothstep(.06,.28,h);
     vec2 c=q*vec2(4.,38.)+vec2(t*.014,0.);
     float mist=waves(c)*.65+waves(2.2*c)*.25+waves(c*6.)*.1;
     vec3 moon=normalize(vec3(.143,.26,-1.));
     float d=length(p-moon);
     vec3 gold=vec3(1.,.28,.106);
     sky+=gold*(.13*exp(-d*5.)+.33*exp(-abs(d-.091)*24.));
     sky+=vec3(2.6,1.28,.53)*(1.-smoothstep(.089,.091,d))*(.8+.2*waves(q*40.));
     float cloud=smoothstep(.54,.78,mist)*(1.-smoothstep(.08,.4,h));
     sky=mix(sky,vec3(.19,.042,.114)+gold*.32*mist*exp(-2.*d),cloud);
     gl_FragColor=vec4(sky,1.);
   }`,
    }),
  );
  sky.frustumCulled = false;
  scene.add(sky);
  return sky;
}

// Mirror across y=0. The shader flips the projected y coordinate.
export class HarborPass extends Bloom {
  private reflection = new T.WebGLRenderTarget(640, 400, { type: T.HalfFloatType });
  private below = new T.PerspectiveCamera();
  private water: T.Mesh;
  constructor(scene: T.Scene, clock: { value: number }, boat: T.Group) {
    super({ samples: 4, threshold: 0.84, strength: 0.62, radius: 1.2 });
    const sea = new T.ShaderMaterial({
      uniforms: {
        t: clock,
        glass: { value: this.reflection.texture },
        boat: { value: boat.position },
      },
      vertexShader: `varying vec4 clip; varying vec3 world;
      void main(){world=(modelMatrix*vec4(position,1.)).xyz;
        clip=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position=clip;}`,
      fragmentShader:
        noise +
        `
      uniform float t;uniform sampler2D glass;uniform vec3 boat;
      varying vec4 clip;varying vec3 world;
      void main(){
       vec2 q=world.xz;
       vec2 uv=clip.xy/clip.w*vec2(.5,-.5)+.5;
       float fade=1.-smoothstep(12.,66.,clip.w);
       float a=waves(q*vec2(1.,6.)+vec2(.43,-1.25)*t);
       float b=waves(q*vec2(2.,9.)+vec2(-.67,1.3)*t+a*1.4);
       float c=waves(q*vec2(5.,24.)+vec2(t,2.1*t)+b*1.35);
       vec2 wake=q-boat.xz;
       float line=abs(abs(wake.x)-(.76+.35*wake.y));
       float trail=smoothstep(-.8,1.,wake.y)*(1.-smoothstep(1.5,6.,wake.y));
       float foam=trail*(1.-smoothstep(0.,.55,line));
       vec2 offs=vec2(b+c-1.,(a+b+c-1.4)*4.)*(.002+.013*fade+foam*.012);
       vec3 glint=texture2D(glass,clamp(uv+offs,.001,.999)).rgb;
       vec3 sea=mix(vec3(.006,.095,.128),vec3(.001,.012,.046),smoothstep(4.,15.,clip.w));
       sea+=.6*vec3(.016,.18,.22)*smoothstep(.62,.91,b*.63+c*.37)*fade;
       sea+=glint*vec3(.58,.68,.79)*(.56+.4*b);
       sea+=vec3(.035,1.42,1.65)*foam*(.085+smoothstep(.4,.83,b*.43+c*.57));
       gl_FragColor=vec4(sea,1.);
      }`,
    });
    this.water = new T.Mesh(new T.PlaneGeometry(1200, 1200), sea);
    this.water.position.z = -290;
    this.water.rotation.x = -Math.PI / 2;
    scene.add(this.water);
  }
  override render(renderer: T.TideRenderer, scene: T.Scene, camera: T.PerspectiveCamera) {
    const view = this.below.copy(camera);
    view.position.y *= -1;
    view.rotation.x *= -1;
    view.rotation.z *= -1;
    const output = renderer.getRenderTarget();
    this.water.visible = false;
    try {
      renderer.setRenderTarget(this.reflection);
      renderer.render(scene, view);
    } finally {
      renderer.setRenderTarget(output);
      this.water.visible = true;
    }
    super.render(renderer, scene, camera);
  }
  override dispose() {
    this.reflection.dispose();
    super.dispose();
  }
}
