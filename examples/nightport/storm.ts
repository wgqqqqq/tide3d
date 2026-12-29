import * as T from '@tide3d/three';
import { ProceduralWorld } from '@tide3d/engine';

// The same clock and closure bit drive the weather and the shipping simulation.
export function storm(scene: T.Scene) {
  const world = new ProceduralWorld(scene, { seed: 7104 });
  for (const side of [-1, 1]) {
    const ridge = world.terrain({
      center: [side * 71, -1.2, -166],
      size: [118, 108],
      height: 53,
      colors: [0x102038, 0x426884],
      island: true,
    });
    world.grove(ridge, { count: 160, height: 6, minimumY: 1, color: 0x143647 });
    const dock = world.terrain({
      center: [side * 40, -0.12, -112],
      size: [30, 18],
      height: 1.15,
      colors: [0x28364b, 0x415273],
    });
    world.district(dock, { height: 11, rows: 2, columns: 6, color: 0x2e425e, light: 0xffb45a });
  }
  const spray = world.weather({ count: 1450, size: [22, 14, 29] });
  const distant = world.weather({ count: 1390, size: [81, 44, 90] });
  const sky = scene.getObjectByName('harbor-sky');
  const sun = scene.children.find((n) => n instanceof T.DirectionalLight) as
    | T.DirectionalLight
    | undefined;
  const sunlight = sun?.intensity ?? 1;
  const clock = { value: 0 };
  const cloud = new T.Mesh(
    new T.SphereGeometry(325, 32, 20),
    new T.ShaderMaterial({
      side: T.BackSide,
      uniforms: { clock },
      vertexShader: `varying vec3 ray;
      void main(){ray=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `
    varying vec3 ray; uniform float clock;
    float hash(vec2 p) {
      vec3 v=fract(p.xyx*vec3(.103,.101,.098));
      v+=dot(v,v.yzx+26.);
      return fract((v.x+v.y)*v.z);
    }
    float mist(vec2 p) {
      vec2 i=floor(p), f=fract(p);
      f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),
        mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.)),f.x),f.y);
    }
    void main(){
      vec3 p=normalize(ray);
      vec2 uv=p.xy/max(.22,abs(p.z));
      vec2 c=uv*vec2(4.,15.)-vec2(clock*.17,0.);
      float q=mist(c)*.54+mist(c*2.6)*.28+mist(c*5.4)*.18;
      vec3 sky=mix(vec3(.105,.19,.37),vec3(.009,.012,.055),smoothstep(-.14,.42,p.y));
      sky*=.21+1.75*q*q;
      float pulse=pow(max(0.,cos(clock*1.85)),14.);
      float path=.137+.058*mist(vec2(uv.y*13.,3.))+.027*mist(vec2(uv.y*42.,4.))-.21*uv.y;
      float x=abs(uv.x-path);
      float bolt=(1.-smoothstep(.23,.41,uv.y))*smoothstep(.01,.1,uv.y);
      sky+=vec3(.3,.58,1.)*pulse*(exp(-x*12.)*.56+bolt*(1.-smoothstep(0.,.003,x))*6.);
      gl_FragColor=vec4(sky,1.);
    }`,
    }),
  );
  cloud.frustumCulled = false;
  scene.add(cloud);
  const light = new T.MeshBasicMaterial({ color: 0xffffff });
  const gate = new T.BoxGeometry(4.4, 0.32, 0.19);
  const signal = new T.Mesh(gate, light);
  signal.position.set(0, 6, -79.73);
  scene.add(signal);
  return {
    update(tick: number, blocked: boolean, hired: boolean, stalled: boolean) {
      const t = (clock.value = tick / 60);
      if (sky) {
        sky.visible = !blocked;
        cloud.position.copy(sky.position);
      }
      const eye = cloud.position;
      if (sun)
        sun.intensity = blocked
          ? sunlight * (0.44 + 0.79 * Math.max(0, Math.cos(t * 1.85)) ** 14)
          : sunlight;
      cloud.visible = blocked;
      const high = eye.y > 20;
      spray.mesh.position.set(eye.x, Math.max(0, eye.y - 7), eye.z - 16);
      distant.mesh.position.set(eye.x, Math.max(0, eye.y - 43), eye.z - 47);
      spray.update(tick, blocked && !high);
      distant.update(tick, blocked);
      light.color.setHex(!blocked ? 0x5effd6 : hired ? 0xffb25c : 0xff2644);
      light.color.multiplyScalar(stalled ? 2.4 + 1.4 * Math.sin(5 * t) : 2.8);
    },
    dispose() {
      if (sky) sky.visible = true;
      if (sun) sun.intensity = sunlight;
      scene.remove(cloud, signal);
      cloud.geometry.dispose();
      cloud.material.dispose();
      gate.dispose();
      light.dispose();
      world.dispose();
    },
  };
}
