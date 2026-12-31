import * as T from '@tide3d/three';

// Talos-II highland twilight sky: cool steel-slate zenith, pale misty horizon,
// low golden-amber sun rim, and the colossal shattered orbital gas-giant & ring
// arching silently above the Protocol Anchor horizon.
const fragment = `
varying vec3 vRay;
uniform float uTime;

float hash(vec2 p) {
  vec3 c = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973));
  c += dot(c, c.yzx + 33.33);
  return fract((c.x + c.y) * c.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float fbm(vec2 v) {
  float sum = 0.0;
  float amp = 0.54;
  for (int i = 0; i < 4; i++) {
    sum += amp * noise(v);
    v = vec2(v.x * 1.68 - v.y * 0.92, v.x * 0.92 + v.y * 1.68) + vec2(17.3, 41.7);
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec3 ray = normalize(vRay);
  float y = ray.y;
  vec3 sunDir = normalize(vec3(-26., 31., -1.));
  float sunDot = max(dot(ray, sunDir), 0.0);

  // Overcast cold industrial twilight with warm sunlit rift near the ridge.
  vec3 zenith = vec3(0.07, 0.165, 0.34);
  vec3 midSky = vec3(0.16, 0.31, 0.5);
  vec3 horizon = vec3(0.63, 0.73, 0.79);
  vec3 sky = mix(horizon, midSky, smoothstep(-0.02, 0.24, y));
  sky = mix(sky, zenith, smoothstep(0.18, 0.72, y));

  // Warm atmospheric scattering around the low sun.
  float sunGlow = pow(sunDot, 5.0) * 0.58 + pow(sunDot, 36.0) * 0.95;
  sky += vec3(1.18, 0.66, 0.34) * sunGlow * smoothstep(-0.05, 0.18, y + 0.05);
  sky += vec3(2.8, 2.0, 1.3) * smoothstep(0.9985, 0.9996, sunDot);

  // Colossal Talos gas-giant parent body framed dramatically in the upper sky.
  vec3 center = normalize(vec3(0.07, 0.39, -0.94)) * 4.0;
  vec3 axis = normalize(vec3(-0.32, 0.92, -0.22));
  float radius = 0.95;
  float along = dot(center, ray);
  float d = length(ray * along - center);
  float hit = 1000.0;
  if (d < radius && along > 0.0) {
    hit = along - sqrt(max(0.0, radius * radius - d * d));
    vec3 n = (ray * hit - center) / radius;
    float lat = dot(n, axis);
    vec2 zone = vec2(n.x + uTime * 0.001, lat);
    float warp = fbm(zone * vec2(4., 9.)) - 0.5;
    float swirl = fbm(zone * vec2(17., 105.) + warp * 5.);
    float bands = 0.5 + 0.23 * sin(lat * 35.0 + warp * 4.0) + (swirl - .5) * .94;
    vec3 body = mix(vec3(.09, .1, .14), vec3(.76, .67, .54), bands);
    float phase = smoothstep(-0.18, 0.85, dot(n, sunDir));
    vec3 lit = mix(vec3(0.045, 0.075, 0.125), body * vec3(1.12, 0.97, 0.86), phase);
    float rim = pow(1.0 - clamp(dot(n, -ray), 0.0, 1.0), 3.2);
    lit += vec3(0.45, 0.74, 0.95) * rim * (0.28 + 0.65 * phase);
    float blend = smoothstep(0.08, 0.42, y) * 0.86;
    sky = mix(sky, lit, blend);
  }

  // Smooth multi-band orbital ring arching behind and across the planet (no Moire).
  float denom = dot(ray, axis);
  if (abs(denom) > 0.0005) {
    float plane = dot(center, axis) / denom;
    if (plane > 0.0 && plane < hit) {
      vec3 p = plane * ray - center;
      float r = length(p);
      if (r > 1.28 && r < 2.58) {
        float inner = smoothstep(1.28, 1.46, r) * (1.0 - smoothstep(1.78, 1.84, r)) * 0.72;
        float outer = smoothstep(1.94, 2.02, r) * (1.0 - smoothstep(2.42, 2.58, r)) * 0.92;
        float thin = smoothstep(1.85, 1.87, r) * (1.0 - smoothstep(1.90, 1.92, r)) * 0.35;
        float dust = 0.82 + 0.18 * fbm(vec2(r * 6.0, atan(p.z, p.x) * 3.0));
        float band = (inner + outer + thin) * dust;
        float arcLit = smoothstep(-1.4, 1.2, dot(normalize(p), sunDir));
        vec3 ringCol = mix(vec3(0.28, 0.40, 0.54), vec3(0.98, 0.84, 0.68), arcLit);
        sky = mix(sky, ringCol, band * smoothstep(0.02, 0.18, y) * 0.66);
      }
    }
  }

  // High-altitude stratocumulus wisps drifting across the highland sky.
  vec2 cloudUv = ray.xz / max(0.09, abs(y) + 0.14);
  vec2 q = cloudUv * vec2(2.4, 5.4) + vec2(uTime * .004, -uTime * .002);
  float cover = fbm(q);
  float edge = fbm(q * 5.3 + cover * 1.8);
  float wisps = smoothstep(.48, .74, .8 * cover + .35 * edge)
    * smoothstep(.02, .19, y) * (1.0 - smoothstep(.25, .63, y));
  vec3 cloudCol = mix(vec3(.42, .57, .71), vec3(1.37, 1.39, 1.38),
    smoothstep(.4, .73, edge) * .7 + .3 * sunDot);
  sky = mix(sky, cloudCol, wisps * .55);

  // Ground mist below the horizon to match exponential fog seamlessly.
  if (y < 0.0) {
    sky = mix(horizon * 0.82, vec3(0.11, 0.15, 0.20), smoothstep(0.0, 0.22, -y));
  }

  gl_FragColor = vec4(sky, 1.0);
}
`;

export function createSky(scene: T.Scene, clock: { value: number }) {
  const dome = new T.Mesh(
    new T.SphereGeometry(420, 48, 32),
    new T.ShaderMaterial({
      side: T.BackSide,
      depthWrite: false,
      uniforms: { uTime: clock },
      vertexShader: `varying vec3 vRay;
void main() {
  vRay = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: fragment,
    }),
  );
  dome.frustumCulled = false;
  scene.add(dome);
  return dome;
}
