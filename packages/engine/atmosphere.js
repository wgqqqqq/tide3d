import {
  BoxGeometry,
  Color,
  DirectionalLight,
  HemisphereLight,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
} from '@tide3d/three';

const smooth = (x) => {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
};
const triple = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);
const daylightSky = new Color(0xfff7ee);
const daylightGround = new Color(0xc4dafc);
const daylightSun = new Color(0xffebcc);
const duskSky = new Color(0xffc4b0);
const duskGround = new Color(0xb19ac6);
const duskSun = new Color(0xff934e);
const overcastSky = new Color(0x94b4d1);
const overcastGround = new Color(0x808cad);
const overcastSun = new Color(0xafd5ef);

// Streaks share one geometry. Only the 3 translation entries change when rain
// is active. Absolute time keeps seeks, pauses and independent replays stable.
function shower(count, center, [width, height, depth], seed) {
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const mesh = new InstancedMesh(
    new BoxGeometry(),
    new MeshBasicMaterial({ color: 0xb0def8 }),
    count,
  );
  mesh.position.fromArray(center);
  mesh.frustumCulled = false;
  mesh.visible = false;
  const phase = new Float32Array(count * 4);
  const m = new Matrix4();
  for (let i = 0; i < count; i++) {
    const widthScale = 0.017 + random() * 0.014;
    m.makeScale(widthScale, 0.19 + random() * 0.36, widthScale);
    // A drop descends along (+0.42, -1, 0). Point its local +Y upstream.
    m.elements[4] = -0.42 * m.elements[5];
    mesh.setMatrixAt(i, m);
    phase[4 * i] = (random() - 0.5) * width;
    phase[4 * i + 1] = random();
    phase[4 * i + 2] = (random() - 0.5) * depth;
    phase[4 * i + 3] = (9 + random() * 5) / height;
  }
  const positions = mesh.instanceMatrix.array;
  return {
    mesh,
    update(seconds) {
      for (let i = 0; i < count; i++) {
        const travel = phase[4 * i + 1] + seconds * phase[4 * i + 3];
        const y = height * (1 - (travel - Math.floor(travel)));
        positions[16 * i + 12] = phase[4 * i] + 0.42 * (height * 0.5 - y);
        positions[16 * i + 13] = y;
        positions[16 * i + 14] = phase[4 * i + 2];
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

export class Atmosphere {
  #sky = new HemisphereLight();
  #sun = new DirectionalLight();
  #rain;
  #state;
  #disposed = false;

  constructor(
    root,
    { rain = 256, center = [0, 0, 0], size = [32, 6, 32], seed = 1, shadows = false } = {},
  ) {
    if (!root?.isObject3D) throw TypeError('Expected an Object3D for the light rig');
    if (!Number.isSafeInteger(rain) || rain < 0 || rain > 8192 || !Number.isSafeInteger(seed))
      throw RangeError('Expected 0..8192 streaks and an integer seed');
    if (!triple(center) || !triple(size) || size.some((n) => n <= 0))
      throw RangeError('Expected a finite center and positive volume dimensions');
    if (typeof shadows !== 'boolean') throw TypeError('Expected a boolean shadows flag');
    if (shadows) {
      const sun = this.#sun;
      const radius = Math.hypot(...size) / 2;
      sun.castShadow = true;
      sun.target.position.fromArray(center);
      sun.shadow.mapSize.set(1024, 1024);
      Object.assign(sun.shadow.camera, {
        left: -radius,
        right: radius,
        top: radius,
        bottom: -radius,
        near: 0.01,
        far: 4 * radius,
      });
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = radius / 1024;
      sun.shadow.intensity = 0.65;
      root.add(sun.target);
    }
    if (rain) this.#rain = shower(rain, center, size, seed);
    root.add(this.#sky, this.#sun);
    if (this.#rain) root.add(this.#rain.mesh);
    this.update(0);
  }

  update(seconds, hour = 12, weather = 'clear') {
    if (this.#disposed) throw Error('Atmosphere has been disposed');
    if (!Number.isFinite(seconds) || !Number.isFinite(hour))
      throw RangeError('Expected finite seconds and hour');
    if (weather !== 'clear' && weather !== 'storm') throw RangeError('Expected clear or storm');
    hour = ((hour % 24) + 24) % 24;
    const angle = ((hour - 6) * Math.PI) / 12;
    const altitude = Math.sin(angle);
    const daylight = smooth((altitude + 0.14) / 0.5);
    const dusk = 1 - smooth((Math.abs(altitude) - 0.02) / 0.5);
    const storm = weather === 'storm';
    const cloud = storm ? 0.8 : 0;
    const sky = this.#sky,
      sun = this.#sun;
    sky.color
      .setHex(0x849eda)
      .lerp(daylightSky, daylight)
      .lerp(duskSky, dusk)
      .lerp(overcastSky, cloud);
    sky.groundColor
      .setHex(0x746d98)
      .lerp(daylightGround, daylight)
      .lerp(duskGround, dusk)
      .lerp(overcastGround, cloud);
    sky.intensity = 1.46 + 0.41 * daylight + 0.14 * dusk;
    sun.color
      .setHex(0x93beff)
      .lerp(daylightSun, daylight)
      .lerp(duskSun, dusk)
      .lerp(overcastSun, cloud);
    sun.intensity = (1.23 + 0.92 * daylight + 1.28 * dusk) * (1 - 0.6 * cloud);
    sun.position.set(-10 - 9 * Math.cos(angle), 6 + 10 * Math.abs(altitude), 7);
    if (sun.castShadow)
      sun.position
        .normalize()
        .multiplyScalar(sun.shadow.camera.far / 2)
        .add(sun.target.position);
    if (this.#rain) {
      this.#rain.mesh.visible = storm;
      if (storm) this.#rain.update(seconds);
    }
    this.#state = {
      hour,
      weather,
      daylight,
      dusk,
      particles: storm && this.#rain ? this.#rain.mesh.count : 0,
    };
    return this;
  }
  snapshot() {
    return { ...this.#state };
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#sky.removeFromParent();
    this.#sun.removeFromParent();
    this.#sun.target.removeFromParent();
    this.#sun.dispose();
    if (this.#rain) {
      const { mesh } = this.#rain;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
      this.#rain = null;
    }
    this.#state.particles = 0;
  }
}
