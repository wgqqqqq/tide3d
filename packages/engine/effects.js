import { displayTransform, bright, blur, composite } from './bloom-glsl.js';
import {
  ACESFilmicToneMapping,
  NeutralToneMapping,
  AdditiveBlending,
  Color,
  BackSide,
  DoubleSide,
  Plane,
  PerspectiveCamera,
  Vector4,
  SphereGeometry,
  LinearFilter, LinearMipmapLinearFilter,
  SRGBColorSpace,
  DataTexture,
  DirectionalLight,
  EquirectangularReflectionMapping,
  Group,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  OctahedronGeometry,
  Vector3,
  HalfFloatType,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
} from '@tide3d/three';

const writeInstance = InstancedMesh.prototype.setMatrixAt;
const positive = (n) => Number.isFinite(n) && n > 0;
const nonnegative = (n) => Number.isFinite(n) && n >= 0;
const finitePoint = (p) => p?.isVector3 && [p.x, p.y, p.z].every(Number.isFinite);

// Small linear RGBA8 panorama with cool skylight and two warm softboxes.
function studioProbe() {
  const pixels = new Uint8Array(64 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 64; x++) {
      const panel = (Math.abs(x - 13) < 4 || Math.abs(x - 47) < 2) && y > 12 && y < 26;
      const v = Math.abs(y - 16) / 16;
      pixels.set(
        panel
          ? [255, 196, 104, 255]
          : y < 16
            ? [28 - 22 * v, 40 - 30 * v, 60 - 41 * v, 255]
            : [156 - 128 * v, 194 - 140 * v, 232 - 94 * v, 255],
        (64 * y + x) * 4,
      );
    }
  const map = new DataTexture(pixels, 64, 32);
  map.mapping = EquirectangularReflectionMapping;
  map.needsUpdate = true;
  return map;
}

// A level is constructed before the previous one leaves. Keep the previous
// rig alive for rollback without restoring a disposed map after a successful switch.
const installations = new WeakMap();
export class StudioLighting {
  #scene;
  #root = new Group();
  #probe;
  #ownsProbe;
  #intensity;
  #enabled = true;

  constructor(
    scene,
    { center = new Vector3(), radius = 12, shadows = true, environment, intensity = 0.85 } = {},
  ) {
    if (!scene?.isScene || !finitePoint(center))
      throw TypeError('Expected a Scene and a finite Vector3 center');
    if (!positive(radius) || !nonnegative(intensity))
      throw RangeError('Expected a positive radius and non-negative intensity');
    if (
      typeof shadows !== 'boolean' ||
      (environment !== undefined &&
        (!environment?.isTexture || environment.mapping !== EquirectangularReflectionMapping))
    )
      throw TypeError('Expected a shadows flag and an equirectangular reflection map');
    const sun = (this.sun = new DirectionalLight(0xffead3, 3.2));
    this.sky = new HemisphereLight(0xdceaff, 0xc79fc0, 0.75);
    sun.target.position.copy(center);
    sun.position
      .set(-1, 1.3, -0.55)
      .normalize()
      .multiplyScalar(2 * radius)
      .add(center);
    sun.castShadow = shadows;
    Object.assign(sun.shadow.camera, {
      left: -radius,
      right: radius,
      top: radius,
      bottom: -radius,
      near: radius / 128,
      far: 4 * radius,
    });
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = radius / 1024;
    sun.shadow.intensity = 0.86;
    this.#root.add(sun, sun.target, this.sky);
    this.#scene = scene;
    this.#probe = environment ?? studioProbe();
    this.#ownsProbe = environment === undefined;
    this.#intensity = intensity;
    let state = installations.get(scene);
    if (!state) {
      state = { environment: scene.environment, intensity: scene.environmentIntensity, rigs: [] };
      installations.set(scene, state);
    }
    state.rigs.at(-1)?.#root.removeFromParent();
    state.rigs.push(this);
    scene.add(this.#root);
    this.#apply();
  }
  #apply() {
    this.#scene.environment = this.#enabled ? this.#probe : null;
    this.#scene.environmentIntensity = this.#intensity;
  }
  get environmentEnabled() {
    return this.#enabled;
  }
  set environmentEnabled(value) {
    if (!this.#scene) throw Error('StudioLighting disposed');
    if (typeof value !== 'boolean') throw TypeError('Expected a boolean environment flag');
    this.#enabled = value;
    if (installations.get(this.#scene).rigs.at(-1) === this) this.#apply();
  }
  dispose() {
    const scene = this.#scene;
    if (!scene) return;
    this.#scene = undefined;
    const state = installations.get(scene);
    const active = state.rigs.at(-1) === this;
    state.rigs.splice(state.rigs.indexOf(this), 1);
    this.#root.removeFromParent();
    if (active) {
      const previous = state.rigs.at(-1);
      if (previous) {
        scene.add(previous.#root);
        previous.#apply();
      } else {
        scene.environment = state.environment;
        scene.environmentIntensity = state.intensity;
        installations.delete(scene);
      }
    }
    this.sun.dispose();
    if (this.#ownsProbe) this.#probe.dispose();
  }
}

export class ParticleEmitter {
  #particles;
  #matrix = new Matrix4();
  #seed;
  #rate;
  #credit = 0;
  #lifetime;
  #speed;
  #gravity;
  #size;
  #lift;
  position = new Vector3();

  constructor(
    root,
    {
      capacity = 128,
      color = 0xffc853,
      size = 0.095,
      speed = 3,
      lift = 1,
      gravity = -4,
      lifetime = 1,
      rate = 0,
      seed = 1,
    } = {},
  ) {
    if (!root?.isObject3D) throw TypeError('Expected an Object3D for the particle root');
    if (
      !Number.isSafeInteger(capacity) ||
      capacity < 1 ||
      capacity > 8192 ||
      !Number.isSafeInteger(seed)
    )
      throw RangeError('Expected a capacity between 1 and 8192 and an integer seed');
    if (
      !positive(size) ||
      !positive(lifetime) ||
      !nonnegative(speed) ||
      !Number.isFinite(lift) ||
      !Number.isFinite(gravity)
    )
      throw RangeError('Invalid particle size, lifetime or velocity');
    this.rate = rate;
    this.#seed = seed;
    this.#size = size;
    this.#speed = speed;
    this.#gravity = gravity;
    this.#lift = lift;
    this.#lifetime = lifetime;
    // Compact live prefix. Each particle stores position, velocity and age.
    this.#particles = new Float32Array(7 * capacity);
    const material = new MeshBasicMaterial({
      color,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const mesh = (this.mesh = new InstancedMesh(new OctahedronGeometry(1), material, capacity));
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.count = 0;
    root.add(mesh);
  }
  get count() {
    return this.mesh.count;
  }
  get rate() {
    return this.#rate;
  }
  set rate(value) {
    if (!nonnegative(value)) throw RangeError('Expected a non-negative particle rate');
    this.#rate = value;
  }
  #random() {
    this.#seed = (Math.imul(this.#seed, 1664525) + 1013904223) >>> 0;
    return this.#seed / 4294967296;
  }
  #write(i) {
    const p = this.#particles,
      k = 7 * i;
    const size = this.#size * (1 - p[k + 6] / this.#lifetime);
    this.mesh.setMatrixAt(
      i,
      this.#matrix.makeScale(size, 1.55 * size, size).setPosition(p[k], p[k + 1], p[k + 2]),
    );
  }
  burst(origin = this.position, count = 24) {
    const p = this.#particles;
    if (!p) throw Error('ParticleEmitter disposed');
    if (!finitePoint(origin) || !Number.isSafeInteger(count) || count < 0)
      throw RangeError('Expected a finite Vector3 and non-negative particle count');
    const added = Math.min(count, p.length / 7 - this.count);
    for (let i = 0; i < added; i++) {
      const index = this.mesh.count++;
      const k = 7 * index;
      const y = 2 * this.#random() - 1,
        angle = this.#random() * Math.PI * 2;
      const speed = (0.35 + 0.65 * this.#random()) * this.#speed,
        radial = Math.sqrt(1 - y * y) * speed;
      origin.toArray(p, k);
      p[k + 3] = Math.cos(angle) * radial;
      p[k + 4] = y * speed + this.#lift;
      p[k + 5] = Math.sin(angle) * radial;
      p[k + 6] = 0;
      this.#write(index);
    }
    if (added) {
      this.mesh.visible = true;
      this.mesh.instanceMatrix.needsUpdate = true;
    }
    return added;
  }
  update(delta) {
    const p = this.#particles;
    if (!p) throw Error('ParticleEmitter disposed');
    if (!nonnegative(delta)) throw RangeError('Expected non-negative seconds');
    if (delta === 0) return;
    const step = globalThis.__tideHost?.stepParticles;
    const countBefore = this.count;
    const target = this.mesh.instanceMatrix.array;
    // Keep public instance storage and custom writers observable. The native
    // operation only borrows the live prefix and returns the updated span.
    if (step && countBefore >= 8 && Number.isInteger(countBefore) &&
        countBefore * 7 <= p.length && this.mesh.setMatrixAt === writeInstance &&
        target instanceof Float32Array && target.length >= countBefore * 16) {
      const result = step(p.subarray(0, countBefore * 7), delta, this.#gravity,
        this.#lifetime, this.#size, 1.55);
      p.set(result.state);
      target.set(result.matrices);
      this.mesh.count = result.count;
    } else {
      for (let i = this.count - 1; i >= 0; i--) {
        const k = i * 7;
        p[k + 6] += delta;
        if (p[k + 6] >= this.#lifetime) {
          const last = --this.mesh.count;
          if (i === last) continue;
          p.copyWithin(k, 7 * last, 7 * last + 7);
        } else {
          p[k] += delta * p[k + 3];
          p[k + 1] += delta * (p[k + 4] + 0.5 * delta * this.#gravity);
          p[k + 2] += delta * p[k + 5];
          p[k + 4] += delta * this.#gravity;
        }
        this.#write(i);
      }
    }
    this.mesh.visible = this.count > 0;
    if (this.count) this.mesh.instanceMatrix.needsUpdate = true;
    this.#credit += this.rate * delta;
    const count = Math.floor(this.#credit);
    this.#credit -= count;
    if (count) this.burst(this.position, Math.min(count, p.length / 7));
  }
  clear() {
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.#credit = 0;
  }
  dispose() {
    if (!this.#particles) return;
    this.#particles = null;
    this.clear();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}

// Mirror aces_display in src/driven/shading.wgsl for post-processed frames.
// Keep the existing packed uniform across all display passes: -1 for
// bypass, >=0 for ACES and -2-exposure for PBR Neutral.
export const displayExposure = (renderer) =>
  renderer.toneMapping === ACESFilmicToneMapping
    ? renderer.toneMappingExposure
    : renderer.toneMapping === NeutralToneMapping
      ? -2 - renderer.toneMappingExposure
      : -1;
// One camera target followed by a real full-screen shader. No per-frame
// resource creation. The renderer translates sampling orientation for us.
export class ColorGrade {
  #size = new Vector2();
  #camera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  #scene = new Scene();
  #target;
  #quad;
  enabled = true;

  constructor({ saturation = 1, vignette = 0.35 } = {}) {
    if (!nonnegative(saturation) || !nonnegative(vignette) || vignette > 1)
      throw RangeError('Expected non-negative saturation and a vignette between 0 and 1');
    this.#target = new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    this.#quad = new Mesh(
      new PlaneGeometry(2, 2),
      new ShaderMaterial({
        depthTest: false,
        depthWrite: false,
        uniforms: {
          imageMap: { value: this.#target.texture },
          saturation: { value: saturation },
          vignette: { value: vignette },
          displayExposure: { value: -1 },
          toScreen: { value: 1 },
        },
        vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
        fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D imageMap;
        uniform float saturation;
        uniform float vignette;
        uniform float toScreen;
        ${displayTransform}
        void main(){
          vec4 source = texture2D(imageMap,vUv);
          vec3 rgb = source.rgb;
          float luma = dot(rgb,vec3(0.2126,0.7152,0.0722));
          vec2 d = 2.0*vUv-1.0;
          float light = 1.0-vignette*smoothstep(0.25,1.7,dot(d,d));
          vec3 color = max(mix(vec3(luma),rgb,saturation),vec3(0.0))*light;
          gl_FragColor=toScreen>0.5 ? vec4(toDisplay(color),1.) : vec4(color,source.a);
        }`,
      }),
    );
    this.#quad.frustumCulled = false;
    this.#scene.add(this.#quad);
  }
  render(renderer, scene, camera, input) {
    if (!this.#target) throw Error('ColorGrade disposed');
    const output = renderer.getRenderTarget();
    // A composer already owns the linear image. Only a standalone call
    // needs to capture the scene and HUD.
    if (!input) {
      if (output) this.#size.set(output.width, output.height);
      else renderer.getDrawingBufferSize(this.#size);
      if (!this.#size.x || !this.#size.y) return;
      this.#target.setSize(this.#size.x, this.#size.y);
      try {
        renderer.setRenderTarget(this.#target);
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(output);
      }
    }
    const uniforms = this.#quad.material.uniforms;
    uniforms.imageMap.value = (input ?? this.#target).texture;
    uniforms.displayExposure.value = displayExposure(renderer);
    uniforms.toScreen.value = output ? 0 : 1;
    renderer.render(this.#scene, this.#camera);
  }
  dispose() {
    if (!this.#target) return;
    this.enabled = false;
    this.#target.dispose();
    this.#quad.geometry.dispose();
    this.#quad.material.dispose();
    this.#quad.removeFromParent();
    this.#target = this.#quad = undefined;
  }
}

// Camera-relative gradient. The map is sampled by the same world renderer
// as other basic meshes. Fog stays on the world, never on the sky itself.
export class SkyDome {
  #map;
  constructor(scene, camera, { zenith = 0x101842, horizon = 0xe99883, ground = 0x342a50 } = {}) {
    if (!scene?.isScene) throw TypeError('Expected a Scene');
    this.#map = new DataTexture(new Uint8Array(4 * 256), 1, 256);
    this.#map.colorSpace = SRGBColorSpace;
    this.#map.magFilter = this.#map.minFilter = LinearFilter;
    this.mesh = new Mesh(
      new SphereGeometry(1, 48, 32),
      new MeshBasicMaterial({
        map: this.#map,
        side: BackSide,
        fog: false,
        toneMapped: false,
      }),
    );
    this.mesh.frustumCulled = false;
    this.setColors(zenith, horizon, ground);
    this.update(camera);
    scene.add(this.mesh);
  }
  setColors(zenith, horizon, ground = 0x342a50) {
    if (!this.#map) throw Error('SkyDome disposed');
    const top = new Color(zenith),
      bottom = new Color(ground),
      rim = new Color(horizon),
      value = new Color();
    for (let row = 0; row < 256; row++) {
      // SphereGeometry uses v=1 at the zenith.
      const h = (row + 0.5) / 128 - 1;
      const t = 1 - Math.pow(1 - Math.abs(h), h > 0 ? 10 : 4);
      const rgb = value
        .copy(rim)
        .lerp(h > 0 ? top : bottom, t)
        .getHex();
      this.#map.image.data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], 4 * row);
    }
    this.#map.needsUpdate = true;
    return this;
  }
  update(camera) {
    if (!this.#map) throw Error('SkyDome disposed');
    if (!camera?.isPerspectiveCamera || !positive(camera.far))
      throw TypeError('Expected a perspective camera with a finite far plane');
    camera.getWorldPosition(this.mesh.position);
    this.mesh.scale.setScalar(camera.far * 0.95);
    return this;
  }
  dispose() {
    if (!this.#map) return;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.#map.dispose();
    this.#map = undefined;
  }
}

export function fullscreen(geometry, uniforms, fragment, clip = false) {
  const scene = new Scene();
  const mesh = new Mesh(
    geometry,
    new ShaderMaterial({
      uniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
      fragmentShader: 'varying vec2 vUv;uniform sampler2D imageMap;\n' + fragment,
    }),
  );
  mesh.layers.enableAll();
  mesh.frustumCulled = false;
  scene.add(mesh);
  // Only private camera-independent filters opt in. The renderer still
  // validates resource versions and reads the live uniforms every time.
  if (clip) scene[Symbol.for('tide3d.clipFilter')] = { mesh, fragment: mesh.material.fragmentShader, vertex: mesh.material.vertexShader };
  return { scene, mesh };
}

// Single horizontal reflector. The mask is drawn with the real scene's depth
// so a passing car or a tree in front of water cannot acquire a ghost image.
const reflected = `
${displayTransform}
uniform sampler2D mirrorMap;
uniform sampler2D materialMap;
uniform sampler2D wetMap;
uniform vec4 wetSettings;
uniform vec4 planeXZ;
uniform mat4 cameraWorld;
uniform vec4 focal;
uniform float mapWeight;
uniform sampler2D maskMap;
uniform float strength;
uniform float toScreen;
uniform vec2 pixel;
void main() {
  vec4 src=texture2D(imageMap,vUv);
  float weight=texture2D(maskMap,vUv).r*strength;
  vec2 p=vec2(1.0-vUv.x,vUv.y);
  vec2 d=pixel*vec2(0.45,1.25);
  vec3 reflected=texture2D(mirrorMap,p).rgb*0.4;
  reflected+=0.15*(texture2D(mirrorMap,p+d).rgb+texture2D(mirrorMap,p-d).rgb);
  d.x=-d.x;
  reflected+=0.15*(texture2D(mirrorMap,p+d).rgb+texture2D(mirrorMap,p-d).rgb);
  if(wetSettings.x>0.){
    vec4 surface=texture2D(materialMap,vUv);
    vec2 xy=surface.rg*2.-1.;
    vec3 vn=vec3(xy,1.-abs(xy.x)-abs(xy.y));
    vn.xy-=sign(vn.xy)*max(-vn.z,0.);
    vec3 n=normalize(mat3(cameraWorld)*vn);
    vec3 ray=normalize(mat3(cameraWorld)*vec3((vUv*2.-1.+focal.zw)/focal.xy,-1.));
    vec3 pos=cameraWorld[3].xyz+ray*(wetSettings.w-cameraWorld[3].y)/min(-.001,ray.y);
    vec2 st=(pos.xz-planeXZ.xy)/planeXZ.zw+.5;
    float wet=wetSettings.x*mix(1.,texture2D(wetMap,st).r,mapWeight);
    float rough=mix(surface.a,wetSettings.y,wet);
    float grazing=pow(1.-clamp(dot(n,-ray),0.,1.),5.);
    vec2 slope=n.xz*wetSettings.z;
    reflected=textureLod(mirrorMap,clamp(p+slope,.001,.999),rough*7.).rgb;
    weight*=wet*mix(.25,1.,grazing)*(1.-rough*.6);
  }
  vec3 color=mix(src.rgb,reflected,weight);
  gl_FragColor=toScreen>0.5 ? vec4(toDisplay(color),1.) : vec4(color,src.a);
}`;

export class PlanarReflection {
  #eye = new PerspectiveCamera();
  #size = new Vector2();
  #dir = new Vector3();
  #plane = new Plane();
  #clip = new Vector4();
  #corner = new Vector4();
  #black = new MeshBasicMaterial({ color: 0, side: DoubleSide, fog: false });
  #skip = new MeshBasicMaterial({ visible: false });
  #zero = new Color(0);
  #objects = [];
  #original = [];
  #target;
  #surface;
  #resolve;
  #scale;
  enabled = true;
  get needsSurface() {
    return this.wetness > 0;
  }
  get texture() {
    return this.#target[1].texture;
  }
  constructor({
    width,
    depth,
    center = [0, 0, 0],
    strength = 0.4,
    scale = 0.5,
    wetness = null,
    wetMap = null,
    roughness = 0.08,
    distortion = 0.04,
  }) {
    Object.assign(this, { wetness, wetMap, roughness, distortion });
    if (
      !positive(width) ||
      !positive(depth) ||
      !positive(scale) ||
      scale > 1 ||
      !Array.isArray(center) ||
      center.length !== 3 ||
      !center.every(Number.isFinite) ||
      !nonnegative(strength) ||
      strength > 1
    )
      throw RangeError('Invalid planar reflection');
    this.#scale = scale;
    const m = new Mesh(
      new PlaneGeometry(width, depth),
      new MeshBasicMaterial({ color: 0xffffff, side: DoubleSide, fog: false }),
    );
    m.position.fromArray(center);
    m.rotation.x = -Math.PI / 2;
    this.#surface = m;
    const hdr = () => new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    const world = hdr(),
      reflection = hdr(),
      mask = new WebGLRenderTarget(1, 1);
    reflection.texture.generateMipmaps = true;
    reflection.texture.minFilter = LinearMipmapLinearFilter;
    this.#target = [world, reflection, mask];
    this.#resolve = fullscreen(
      new PlaneGeometry(2, 2),
      {
        imageMap: { value: world.texture },
        mirrorMap: { value: reflection.texture },
        wetSettings: { value: new Vector4() },
        materialMap: { value: null },
        wetMap: { value: null },
        planeXZ: { value: new Vector4(0, 0, width, depth) },
        cameraWorld: { value: new Matrix4() },
        focal: { value: new Vector4() },
        mapWeight: { value: 0 },
        maskMap: { value: mask.texture },
        strength: { value: strength },
        pixel: { value: new Vector2() },
        displayExposure: { value: -1 },
        toScreen: { value: 1 },
      },
      reflected,
    );
  }
  get overlayRoot() {
    return this.#resolve.scene;
  }
  get strength() {
    return this.#resolve.mesh.material.uniforms.strength.value;
  }
  set strength(value) {
    if (!nonnegative(value) || value > 1)
      throw RangeError('Expected reflection strength in [0, 1]');
    this.#resolve.mesh.material.uniforms.strength.value = value;
  }
  get position() {
    return this.#surface.position;
  }
  #reflectedCamera(camera) {
    const eye = this.#eye,
      y = this.position.y;
    camera.getWorldPosition(eye.position);
    if (eye.position.y <= y + 1e-4) return false;
    eye.position.y = 2 * y - eye.position.y;
    const direction = camera.getWorldDirection(this.#dir);
    direction.y *= -1;
    eye.up.set(0, 1, 0).transformDirection(camera.matrixWorld);
    eye.up.y *= -1;
    eye.lookAt(direction.add(eye.position));
    eye.updateMatrixWorld();
    eye.near = camera.near;
    eye.far = camera.far;
    eye.layers.mask = camera.layers.mask;
    eye.projectionMatrix.copy(camera.projectionMatrix);
    // X is reversed in the mirrored image, including a TAA projection offset.
    eye.projectionMatrix.elements[8] *= -1;
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
    // Replace the near plane with the reflecting plane in eye coordinates.
    const plane = this.#plane;
    plane.normal.set(0, 1, 0);
    plane.constant = -y;
    plane.applyMatrix4(eye.matrixWorldInverse);
    const v = this.#clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const q = this.#corner
      .set(Math.sign(v.x) || 1, Math.sign(v.y) || 1, 1, 1)
      .applyMatrix4(eye.projectionMatrixInverse);
    if (v.dot(q) <= 1e-6) return false;
    v.multiplyScalar(2 / v.dot(q));
    const e = eye.projectionMatrix.elements;
    e[2] = v.x;
    e[6] = v.y;
    e[10] = v.z + 1;
    e[14] = v.w;
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
    return true;
  }
  capture(renderer, scene, camera, width, height) {
    if (!this.#target) throw Error('PlanarReflection disposed');
    if (!camera.isPerspectiveCamera || scene.overrideMaterial)
      throw Error('PlanarReflection expects a perspective camera and original materials');
    if (!this.enabled || !this.#reflectedCamera(camera)) return null;
    if (![width, height].every((v) => Number.isSafeInteger(v) && v > 0))
      throw RangeError('Invalid planar capture dimensions');
    const prior = renderer.getRenderTarget(),
      mirror = this.#target[1];
    try {
      mirror.setSize(Math.ceil(width * this.#scale), Math.ceil(height * this.#scale));
      renderer.setRenderTarget(mirror);
      renderer.render(scene, this.#eye);
      return mirror.texture;
    } finally {
      renderer.setRenderTarget(prior);
    }
  }
  #mask(renderer, scene, camera, target) {
    const bg = scene.background,
      fog = scene.fog,
      shadow = renderer.shadowMap.enabled;
    try {
      scene.background = this.#zero;
      scene.fog = null;
      renderer.shadowMap.enabled = false;
      scene.traverseVisible((o) => {
        if (!o.isMesh) return;
        this.#objects.push(o);
        this.#original.push(o.material);
        o.material = o.material.visible && o.material.depthWrite ? this.#black : this.#skip;
      });
      scene.add(this.#surface);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    } finally {
      this.#surface.removeFromParent();
      for (let i = 0; i < this.#objects.length; i++) this.#objects[i].material = this.#original[i];
      this.#objects.length = this.#original.length = 0;
      renderer.shadowMap.enabled = shadow;
      scene.background = bg;
      scene.fog = fog;
    }
  }
  render(renderer, scene, camera, input, frame) {
    if (!this.#target) throw Error('PlanarReflection disposed');
    if (
      ![this.wetness ?? 0, this.roughness, this.distortion].every((v) => nonnegative(v) && v <= 1)
    )
      throw RangeError('Invalid wet reflection parameters');
    if (this.wetness === 0) {
      if (input) return false;
      return renderer.render(scene, camera);
    }
    if (this.needsSurface && !frame?.normalMaterial)
      throw Error('Wet reflection requires EffectComposer camera attachments');
    const output = renderer.getRenderTarget();
    if (!camera.isPerspectiveCamera || scene.overrideMaterial)
      throw Error('PlanarReflection expects a perspective camera and original materials');
    if (output && output.texture?.type !== HalfFloatType)
      throw Error('PlanarReflection requires a half-float target');
    // Keep the current read buffer when there is no visible reflection.
    if (!this.enabled || !this.#reflectedCamera(camera)) {
      if (input) return false;
      return renderer.render(scene, camera);
    }
    if (output) this.#size.set(output.width, output.height);
    else renderer.getDrawingBufferSize(this.#size);
    const { x: w, y: h } = this.#size;
    if (!w || !h) return;
    const [world, reflection, mask] = this.#target;
    if (!input) world.setSize(w, h);
    mask.setSize(w, h);
    reflection.setSize(Math.ceil(w * this.#scale), Math.ceil(h * this.#scale));
    const u = this.#resolve.mesh.material.uniforms;
    u.imageMap.value = (input ?? world).texture;
    u.toScreen.value = output ? 0 : 1;
    u.displayExposure.value = displayExposure(renderer);
    u.pixel.value.set(1 / reflection.width, 1 / reflection.height);
    u.materialMap.value = frame?.normalMaterial ?? mask.texture;
    u.wetMap.value = this.wetMap ?? mask.texture;
    u.mapWeight.value = this.wetMap ? 1 : 0;
    u.wetSettings.value.set(this.wetness ?? 0, this.roughness, this.distortion, this.position.y);
    u.cameraWorld.value.copy(camera.matrixWorld);
    const proj = camera.projectionMatrix.elements;
    u.focal.value.set(proj[0], proj[5], proj[8], proj[9]);
    u.planeXZ.value.x = this.position.x;
    u.planeXZ.value.y = this.position.z;
    try {
      renderer.setRenderTarget(reflection);
      renderer.render(scene, this.#eye);
      if (!input) {
        renderer.setRenderTarget(world);
        renderer.render(scene, camera);
      }
      this.#mask(renderer, scene, camera, mask);
    } finally {
      renderer.setRenderTarget(output);
    }
    renderer.render(this.#resolve.scene, camera);
  }
  dispose() {
    if (!this.#target) return;
    this.enabled = false;
    for (const target of this.#target) target.dispose();
    this.#target = null;
    this.#black.dispose();
    this.#skip.dispose();
    for (const mesh of [this.#surface, this.#resolve.mesh]) {
      mesh.material.dispose();
      mesh.geometry.dispose();
    }
  }
}

// Capture -> threshold at quarter resolution -> two separable blur passes
// -> linear addition and display transform. The UI joins only the last draw.
export class Bloom {
  #size = new Vector2();
  #targets;
  #passes;
  #uniforms;
  enabled = true;
  constructor({ threshold = 0.7, radius = 1, strength = 1.1, samples = 0 } = {}) {
    if (![0, 1, 4].includes(samples)) throw RangeError('Bloom samples must be 0, 1 or 4');
    this.#uniforms = { strength: { value: 0 }, threshold: { value: 0 }, radius: 1 };
    this.strength = strength;
    this.threshold = threshold;
    this.radius = radius;
    const target = (depthBuffer) =>
      new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer });
    const world = target(true),
      a = target(false),
      b = target(false);
    world.samples = samples;
    this.#targets = [world, a, b];
    const geometry = new PlaneGeometry(2, 2);
    const axis = () => ({ value: new Vector2() });
    const source = (t) => ({ value: t.texture });
    const u = this.#uniforms;
    u.exposure = { value: -1 };
    u.stride = axis();
    u.sigma = { value: 1 };
    u.dx = axis();
    u.dy = axis();
    this.#passes = [
      fullscreen(
        geometry,
        { imageMap: source(world), threshold: u.threshold, strideUv: u.stride },
        bright,
        true,
      ),
      fullscreen(geometry, { imageMap: source(a), axis: u.dx, sigma: u.sigma }, blur, true),
      fullscreen(geometry, { imageMap: source(b), axis: u.dy, sigma: u.sigma }, blur, true),
      fullscreen(
        geometry,
        {
          imageMap: source(world),
          bloomMap: source(a),
          strength: u.strength,
          displayExposure: u.exposure,
        },
        composite,
      ),
    ];
  }
  get overlayRoot() {
    return this.#passes?.[3].scene;
  }
  get strength() {
    return this.#uniforms.strength.value;
  }
  set strength(v) {
    if (!nonnegative(v)) throw RangeError('Expected non-negative bloom strength');
    this.#uniforms.strength.value = v;
  }
  get radius() {
    return this.#uniforms.radius;
  }
  set radius(v) {
    if (!positive(v)) throw RangeError('Expected positive bloom radius');
    this.#uniforms.radius = v;
  }
  get threshold() {
    return this.#uniforms.threshold.value;
  }
  set threshold(v) {
    if (!nonnegative(v)) throw RangeError('Expected non-negative bloom threshold');
    this.#uniforms.threshold.value = v;
  }
  render(renderer, scene, camera) {
    if (!this.#targets) throw Error('Bloom disposed');
    const output = renderer.getRenderTarget();
    if (output) throw Error('Bloom requires the game canvas');
    renderer.getDrawingBufferSize(this.#size);
    const { x: w, y: h } = this.#size;
    if (!w || !h) return;
    const [world, a, b] = this.#targets;
    world.setSize(w, h);
    a.setSize(Math.ceil(w / 4), Math.ceil(h / 4));
    b.setSize(a.width, a.height);
    const u = this.#uniforms;
    u.exposure.value = displayExposure(renderer);
    u.stride.value.set(0.25 / a.width, 0.25 / a.height);
    u.sigma.value = Math.max(0.01, Math.min(10, (this.radius * a.height) / 100));
    u.dx.value.set(1 / a.width, 0);
    u.dy.value.set(0, 1 / a.height);
    const [extract, horizontal, vertical, resolve] = this.#passes;
    try {
      renderer.setRenderTarget(world);
      renderer.render(scene, camera);
      renderer.setRenderTarget(a);
      renderer.render(extract.scene, camera);
      renderer.setRenderTarget(b);
      renderer.render(horizontal.scene, camera);
      renderer.setRenderTarget(a);
      renderer.render(vertical.scene, camera);
    } finally {
      renderer.setRenderTarget(output);
    }
    // Keep the linear-to-display conversion and the same scene path when
    // toggling glow. Skipping the resolve changes the background and exposure.
    const strength = u.strength.value;
    if (!this.enabled) u.strength.value = 0;
    try {
      renderer.render(resolve.scene, camera);
    } finally {
      u.strength.value = strength;
    }
  }
  dispose() {
    if (!this.#targets) return;
    this.enabled = false;
    for (const target of this.#targets) target.dispose();
    this.#passes[0].mesh.geometry.dispose();
    for (const { mesh } of this.#passes) {
      mesh.material.dispose();
      mesh.removeFromParent();
    }
    this.#passes = this.#targets = undefined;
  }
}
