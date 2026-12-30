// Analytic HDR sky for display and probe capture. Scattering coefficients,
// air mass, sun and phase functions adapted from Three.js r188 Sky.js
// (MIT, Copyright three.js authors). Cloud opacity uses a cheaper 2-D field.
import {
  BackSide,
  BoxGeometry,
  Color,
  DataTexture,
  DataUtils,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  RGBAFormat,
  Vector3,
} from './three.core.js';

function parameters() {
  const values = {
    sunPosition: new Vector3(),
    sunSize: 1,
    showSunDisc: 1,
    rayleigh: 1,
    turbidity: 2,
    mieCoefficient: 0.005,
    mieDirectionalG: 0.8,
    mieDirectionalGSpread: 0,
    mieColor: new Color(0.451084, 0.681483, 1),
    mieAlbedo: new Color(1, 1, 1),
    absorptionScale: 1,
    absorptionColor: new Color(0.3125, 1, 0.04375),
    cloudScale: 0.0002,
    cloudSpeed: 0.00002,
    cloudCoverage: 0.4,
    cloudDensity: 0.4,
    cloudElevation: 0.5,
    time: 0,
  };
  return Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
}
const clamp = (x) => Math.min(1, Math.max(0, x));
function smooth(x) {
  const f = clamp(x);
  return f * f * (3 - 2 * f);
}
const fract = (x) => x - Math.floor(x);
const mix = (a, b, t) => a + (b - a) * t;
function gradient(x, y, dx, dy) {
  x = x & 31;
  y = y & 31;
  let a = fract(x * 0.1031),
    b = fract(y * 0.103),
    c = fract(x * 0.0973);
  const k = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += k;
  b += k;
  c += k;
  return (2 * fract((a + b) * c) - 1) * dx + (2 * fract((a + c) * b) - 1) * dy;
}
function noise(u, v) {
  const x = Math.floor(u),
    y = Math.floor(v),
    a = u - x,
    b = v - y;
  const t = a * a * a * (a * (6 * a - 15) + 10);
  return (
    mix(
      mix(gradient(x, y, a, b), gradient(x + 1, y, a - 1, b), t),
      mix(gradient(x, y + 1, a, b - 1), gradient(x + 1, y + 1, a - 1, b - 1), t),
      b * b * b * (b * (6 * b - 15) + 10),
    ) * 1.6
  );
}
function clouds(u, x, y, z) {
  if (y <= 0 || u.cloudCoverage <= 0 || u.cloudDensity <= 0) return 0;
  const shell = 2 / (Math.sqrt(y * y + 0.015) + y);
  const scale = (600 * u.cloudScale * shell) / (1 - 0.9 * clamp(u.cloudElevation));
  const drift = 600 * u.time * u.cloudSpeed;
  let a = x * scale + drift,
    b = z * scale + drift;
  let sum = 0.5,
    weight = 0.396;
  for (let i = 0; i < 4; i++) {
    sum += noise(a, b) * weight;
    const next = (a * 0.8 + b * 0.6) * 2.08 + drift / 3;
    b = (b * 0.8 - a * 0.6) * 2.08 + drift / 3;
    a = next;
    weight *= 0.5;
  }
  return (
    smooth(y / (0.015 + 0.03 * clamp(u.cloudElevation))) *
    (1 - Math.exp(-Math.max(0, sum + u.cloudCoverage - 1) * u.cloudDensity * 18))
  );
}
const beta = [5.804543e-6, 1.35629114e-5, 3.02659025e-5];
const skyOffset = [0, 0.0003, 0.00075],
  limb = [0.561, 0.479, 0.3568],
  center = [0.6585, 0.7815, 0.9648];
function bake(u) {
  const width = 1024,
    height = width / 2;
  const data = new Uint16Array(width * height * 4);
  const sun = u.sunPosition.clone().normalize();
  if (!sun.lengthSq()) sun.set(0, 1, 0);
  const elevation = Math.max(0, sun.y);
  const energy = 1000 * Math.max(0, 1 - Math.exp((Math.acos(sun.y) - 1.611073) / 1.5));
  const air = (0.016 * u.absorptionScale) / Math.sqrt(elevation * elevation + 0.004);
  const mie = 0.434 * 2e-18 * 4.0790479543861094e14 * u.turbidity * u.mieCoefficient;
  const horizon = clamp(1 - sun.y) ** 5;
  const radius = 0.009308389 * u.sunSize;
  const coefficients = beta.map((b, i) => {
    const r = b * Math.max(0, u.rayleigh + Math.min(0, Math.exp(sun.y) - 1));
    const m = mie * u.mieColor.toArray()[i];
    const g = Math.max(
      -0.99,
      Math.min(0.99, u.mieDirectionalG + (i - 1) * u.mieDirectionalGSpread),
    );
    const e = energy * Math.exp(-air * u.absorptionColor.toArray()[i]);
    const sc = e / Math.max(1e-12, r + m);
    return {
      r: r * sc,
      m: m * u.mieAlbedo.toArray()[i] * sc,
      g,
      e,
      attenuation: r * 8400 + m * 1250,
      beam: e * Math.exp(-(r * 4600 + m * 190) / Math.max(0.1, elevation + 0.03)),
    };
  });
  const X = new Float64Array(width),
    Z = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    const phi = ((i + 0.5) / width - 0.5) * Math.PI * 2;
    X[i] = Math.cos(phi);
    Z[i] = Math.sin(phi);
  }
  let p = 0;
  for (let j = 0; j < height; j++) {
    const theta = ((j + 0.5) / height - 0.5) * Math.PI;
    const y = Math.sin(theta),
      scale = Math.cos(theta),
      h = Math.max(0, y);
    const distance = 1 / (h + 0.02739 / (1 + h * (18.6 + 26 * h)));
    const transmission = coefficients.map((c) => Math.exp(-distance * c.attenuation));
    const cloudTransmittance = Math.exp(
      -distance * coefficients[1].attenuation * mix(0.35, 0.08, u.cloudElevation),
    );
    const mask = smooth((y + 0.15) / 0.15),
      phase = smooth((y + 0.06) / 0.06) * 0.07957747;
    for (let i = 0; i < width; i++) {
      const x = X[i] * scale,
        z = Z[i] * scale;
      const cos = x * sun.x + y * sun.y + z * sun.z;
      const ray = 0.059683104 * (1 + (0.5 + 0.5 * mask * cos) ** 2);
      const mu2 = radius > 0 ? clamp(1 - (2 * (1 - cos)) / (radius * radius)) : 0;
      const disc = 760 * smooth(10 * mu2) * smooth((y + 0.002) / 0.004) * u.showSunDisc;
      const cloud = clouds(u, x, y, z) * cloudTransmittance;
      for (let k = 0; k < 3; k++) {
        const { r, m, g, e, beam } = coefficients[k],
          t = transmission[k];
        const hg = m ? (phase * (1 - g * g)) / Math.max(0.0001, 1 - 2 * g * cos + g * g) ** 1.5 : 0;
        const power = r * ray + m * hg;
        const lin = Math.max(0, power * (1 - t));
        const sky =
          0.04 * lin * Math.sqrt(lin) * mix(1, Math.sqrt(Math.max(0, power * t)), horizon) +
          skyOffset[k];
        const direct = disc * (limb[k] + center[k] * Math.sqrt(mu2)) * Math.min(80, e * t);
        const value = mix(sky + 0.004 * t + direct, sky * 0.6 + beam * 0.019, cloud);
        data[p++] = DataUtils.toHalfFloat(Math.min(65504, Math.max(0, value)));
      }
      data[p++] = 0x3c00;
    }
  }
  const map = new DataTexture(data, width, height, RGBAFormat, HalfFloatType);
  map.mapping = EquirectangularReflectionMapping;
  map.colorSpace = LinearSRGBColorSpace;
  map.needsUpdate = true;
  return map;
}

export class Sky extends Mesh {
  isSky = true;
  #key;
  #map;
  constructor() {
    super(
      new BoxGeometry(),
      new MeshBasicMaterial({ side: BackSide, depthWrite: false, fog: false }),
    );
    this.frustumCulled = false;
    this.material.uniforms = parameters();
  }
  tidePanorama() {
    const u = {},
      values = [];
    for (const [key, { value }] of Object.entries(this.material.uniforms)) {
      u[key] = value;
      if (value?.isColor || value?.isVector3) values.push(...value.toArray());
      else values.push(value);
    }
    if (!values.every(Number.isFinite))
      throw Error('TIDE_SKY_UNSUPPORTED: expected finite sky parameters');
    const key = values.join(',');
    if (this.#map && key === this.#key) return this.#map;
    const map = bake(u);
    this.#map?.dispose();
    this.#key = key;
    this.#map = map;
    return map;
  }
  dispose() {
    this.#map?.dispose();
    this.#map = undefined;
    this.geometry.dispose();
    this.material.dispose();
  }
}
