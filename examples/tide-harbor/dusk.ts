import * as T from '@tide3d/three';
import * as N from '@tide3d/three/webgpu';
import { type Level, PlanarReflection } from '@tide3d/engine';
import { EffectComposer, RenderPass, VolumetricFog } from '@tide3d/engine/composer';

const sunlight = new T.Vector3(0.91, 0.27, -1).normalize();
export const lanternPosition = new T.Vector3(146.2, 23.8, -17);
const seaLevel = -1.2;
const horizon = 700;
let skyPixels: Uint8Array | undefined;

// A fixed sunset permits baking the angular part of single scattering once.
// Rayleigh and forward Mie lobes share a reddened, low solar direction.
function sunsetMap() {
  const w = 768,
    h = 384;
  if (!skyPixels) {
    const pixels = new Uint8Array(w * h * 4);
    const g = 0.82;
    const cloud = (x: number, y: number) => {
      // Wind-stretched wisps. Integer azimuth frequencies close the seam.
      const a = x * ((Math.PI * 2) / w);
      const bank =
        Math.sin(11 * a + 3 * y) + 0.57 * Math.sin(29 * a - y) + 0.38 * Math.sin(57 * a - 6 * y);
      const relief = Math.sin(y * 55 + bank) * 0.6 + Math.sin(y * 122 + bank * 0.7) * 0.4;
      return Math.max(0, relief + 0.64 * bank - 0.61) * 0.15;
    };
    const phase = Array.from({ length: w }, (_, i) => {
      const phi = ((i + 0.5) * 2 * Math.PI) / w;
      return -Math.cos(phi) * sunlight.x + Math.sin(phi) * sunlight.z;
    });
    for (let j = 0; j < h; j++) {
      const theta = ((j + 0.5) / h - 0.5) * Math.PI;
      const up = Math.sin(theta),
        flat = Math.cos(theta);
      const airMass = 1 / Math.max(0.075, up + 0.08);
      const rim = Math.exp(-Math.abs(up) * 4.4);
      const ground = Math.min(1, Math.max(0, 1 + up * 5));
      const ray = [0.043, 0.094, 0.212].map((b) => 1 - Math.exp(-airMass * b));
      for (let i = 0; i < w; i++) {
        const mu = phase[i] * flat + sunlight.y * up;
        const molecular = 0.75 * (1 + mu * mu);
        const aerosol = (1 - g * g) / Math.pow(1 + g * g - 2 * g * mu, 1.5);
        const warm = 0.021 * aerosol;
        const haze = rim * (0.72 + 0.24 * mu);
        const vapor = up > 0 && up < 0.6 ? cloud(i, up) * (1 - up / 0.6) : 0;
        const index = (j * w + i) * 4;
        pixels[index] =
          255 * Math.min(1, 0.12 + ground * (ray[0] * molecular + haze + warm + vapor * 1.1));
        pixels[index + 1] =
          255 *
          Math.min(
            1,
            0.22 + ground * (ray[1] * molecular * 0.55 + 0.21 * haze + warm * 0.56 + vapor * 0.59),
          );
        pixels[index + 2] =
          255 *
          Math.min(
            1,
            0.38 + ground * (ray[2] * molecular * 0.48 - 0.16 * haze + warm * 0.26 + vapor * 0.29),
          );
        pixels[index + 3] = 255;
      }
    }
    skyPixels = pixels;
  }
  const map = new T.DataTexture(skyPixels, w, h);
  map.colorSpace = T.SRGBColorSpace;
  map.minFilter = map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function ocean(level: Level, black?: T.MeshBasicMaterial) {
  const phase = N.uniform(0);
  const p = N.positionWorld;
  const swell = p.z.mul(1.8).add(p.x.mul(0.72)).add(phase).sin();
  const chop = p.x.mul(2.8).sub(p.z.mul(4.7)).sub(phase.mul(1.7)).sin();
  const ripple = p.z.mul(10.2).add(phase).sin();
  const waves = swell.add(chop.mul(0.45)).add(ripple.mul(0.27));
  const material =
    black ??
    level.own(
      new N.MeshStandardNodeMaterial({
        color: 0x1b536c,
        roughness: 0.112,
        metalness: 0.38,
        worldNormalNode: N.vec3(chop.mul(0.036), 1, waves.mul(0.065)),
        planarReflectionNode: N.float(0.96),
      }),
    );
  const mesh = new T.Mesh(level.own(new T.PlaneGeometry(1200, 1200)), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = seaLevel;
  level.add(mesh);
  return (time: number) => {
    phase.value = time * 1.38;
  };
}

// Resolve the linear scene behind the full-resolution, ungraded HUD.
const display = `
varying vec2 vUv;
uniform sampler2D imageMap;
uniform vec2 pixel, lantern;
uniform float lit;
vec3 bright(vec2 d) {
  vec3 c=texture2D(imageMap, vUv + pixel*d).rgb;
  return max(c-vec3(.83),vec3(0.));
}
void main() {
  vec3 c=texture2D(imageMap,vUv).rgb;
  vec3 glow=bright(vec2(-1.,-1.))+bright(vec2(1.,-1.))+bright(vec2(-1.,1.))+bright(vec2(1.,1.));
  glow+=.55*(bright(vec2(3.,0.))+bright(vec2(-3.,0.))+bright(vec2(0.,3.))+bright(vec2(0.,-3.)));
  c+=glow*.074;
  vec2 d=(vUv-lantern)*vec2(pixel.y/pixel.x,1.);
  float cone=1.-smoothstep(.015, .018+.13*max(d.x,0.),abs(d.y+.12*d.x));
  c+=lit*vec3(1.,.68,.22)*(1.6*exp(-length(d)*16.)+cone*smoothstep(0.,.07,d.x)*exp(-3.*max(d.x,0.)));
  vec2 off=vUv-.5;
  c=max(vec3(0.),c*(1.21-.57*dot(off,off)));
  c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14);
  vec3 rgb=mix(12.92*c,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c));
  gl_FragColor=vec4(rgb,1.);
}
`;

export function dusk(level: Level, scene: T.Scene, camera: T.PerspectiveCamera) {
  const sky = new T.Mesh(
    level.own(new T.SphereGeometry(horizon, 64, 40)),
    level.own(
      new T.MeshBasicMaterial({ map: level.own(sunsetMap()), side: T.BackSide, fog: false }),
    ),
  );
  sky.frustumCulled = false;
  const sun = new T.Mesh(
    level.own(new T.SphereGeometry(14, 36, 22)),
    level.own(new T.MeshBasicMaterial({ color: new T.Color().setRGB(4.6, 2.7, 1.2), fog: false })),
  );
  const ambient = new T.HemisphereLight(0xbad4ff, 0x6c7093, 1.65);
  const key = new T.DirectionalLight(0xffc489, 3.85);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, {
    left: -104,
    right: 104,
    top: 104,
    bottom: -104,
    near: 1,
    far: 440,
  });
  level.add(sky, sun, ambient, key, key.target);

  const world = level.own(new RenderPass(scene, camera));
  const mirror = level.own(
    new PlanarReflection({
      width: 1200,
      depth: 1200,
      center: [0, seaLevel, 0],
      scale: 0.45,
    }),
  );
  world.planarReflection = mirror;
  const mist = level.own(
    new VolumetricFog(key, {
      packDepth: true,
      density: 0.0022,
      heightFalloff: 0.057,
      anisotropy: 0.31,
      steps: 12,
      resolutionScale: 0.35,
      shadows: false,
      maxDistance: 260,
      ambient: new T.Vector3(0.097, 0.168, 0.32),
      local: {
        min: new T.Vector3(-41, -2, -144),
        max: new T.Vector3(-23, 5, 168),
        multiplier: 2.2,
      },
    }),
  );
  const uniforms = {
    imageMap: { value: null as T.Texture | null },
    pixel: { value: new T.Vector2() },
    lantern: { value: new T.Vector2() },
    lit: { value: 0 },
  };
  const plane = new T.Mesh(
    level.own(new T.PlaneGeometry(2, 2)),
    level.own(
      new T.ShaderMaterial({
        uniforms,
        depthWrite: false,
        depthTest: false,
        vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
        fragmentShader: display,
      }),
    ),
  );
  plane.frustumCulled = false;
  plane.renderOrder = -1;
  const overlayRoot = new T.Scene();
  overlayRoot.add(plane);
  const size = new T.Vector2();
  const projected = new T.Vector3();
  let composer: EffectComposer | undefined;
  let lastSize = '';
  return level.own({
    enabled: true,
    overlayRoot,
    update(x: number, z: number) {
      sky.position.copy(camera.position);
      sun.position.copy(camera.position).addScaledVector(sunlight, horizon - 32);
      key.target.position.set(x, 0, z);
      key.position.copy(key.target.position).addScaledVector(sunlight, 220);
    },
    setBeam(lit: boolean) {
      uniforms.lit.value = Number(lit);
    },
    render(renderer: T.TideRenderer) {
      if (!composer) {
        composer = new EffectComposer(renderer);
        composer.renderToScreen = false;
        composer.addPass(world);
        composer.addPass(mist);
      }
      renderer.getDrawingBufferSize(size);
      const key = size.x + '/' + size.y + '/' + renderer.getPixelRatio();
      if (lastSize !== key) {
        const scale = Math.min(1, 1280 / size.x, 800 / size.y) / renderer.getPixelRatio();
        composer.setSize(size.x * scale, size.y * scale);
        lastSize = key;
      }
      projected.copy(lanternPosition).project(camera);
      uniforms.lantern.value.set(0.5 + 0.5 * projected.x, 0.5 + 0.5 * projected.y);
      composer.render();
      const image = composer.readBuffer;
      uniforms.pixel.value.set(1 / image.width, 1 / image.height);
      uniforms.imageMap.value = image.texture;
      renderer.render(overlayRoot, camera);
    },
    dispose() {
      composer?.dispose();
    },
  });
}
