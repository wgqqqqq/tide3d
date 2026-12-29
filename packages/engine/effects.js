import {
  AdditiveBlending,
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
        },
        vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
        fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D imageMap;
        uniform float saturation;
        uniform float vignette;
        void main(){
          vec3 rgb = texture2D(imageMap,vUv).rgb;
          float luma = dot(rgb,vec3(0.2126,0.7152,0.0722));
          vec2 d = 2.0*vUv-1.0;
          float light = 1.0-vignette*smoothstep(0.25,1.7,dot(d,d));
          vec3 color = max(mix(vec3(luma),rgb,saturation),vec3(0.0))*light;
          vec3 high = 1.055*pow(color,vec3(1.0/2.4))-0.055;
          gl_FragColor=vec4(mix(color*12.92,high,step(vec3(0.0031308),color)),1.0);
        }`,
      }),
    );
    this.#quad.frustumCulled = false;
    this.#scene.add(this.#quad);
  }
  render(renderer, scene, camera) {
    if (!this.#target) throw Error('ColorGrade disposed');
    const output = renderer.getRenderTarget();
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
