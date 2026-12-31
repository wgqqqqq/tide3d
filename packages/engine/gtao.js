// Adapted from three.js r188 (9f7518675), examples/jsm/tsl/display/
// GTAONode.js and depthAwareBlur.js. MIT, see THREE-LICENSE.txt.
// The host supplies linear distance and oct normals, so neither projected
// depth nor the upstream TSL renderer is required.
import { HalfFloatType, PlaneGeometry, Vector2, WebGLRenderTarget } from '@tide3d/three';
import { fullscreen } from './effects.js';

const horizons = `
uniform sampler2D tNormalMaterial;
uniform vec2 focal;
uniform vec2 pixelSize;
uniform float radius;
uniform float thickness;
uniform float scale;

vec3 viewNormal(vec2 encoded) {
  vec2 f = 2. * encoded - 1.;
  vec3 n = vec3(f, 1. - abs(f.x) - abs(f.y));
  n.xy += mix(vec2(1.), vec2(-1.), step(vec2(0.), f)) * max(-n.z, 0.);
  return normalize(n);
}
vec3 viewPosition(vec2 uv, float z) {
  return vec3((2. * uv - 1.) / focal, -1.) * z;
}
float horizon(vec2 uv, vec3 center, vec3 viewDir, float previous) {
  if (min(uv.x, uv.y) <= 0. || max(uv.x, uv.y) >= 1.) return previous;
  float z = texture2D(imageMap, uv).a;
  if (z <= 0. || z >= 65500.) return previous;
  vec3 delta = viewPosition(uv, z) - center;
  float d = length(delta);
  if (abs(delta.z) >= thickness || d >= radius) return previous;
  float h = dot(viewDir, delta) / max(d, 0.0001);
  float r = d / radius;
  return mix(max(previous, h), previous, r * r);
}

void main() {
  float z = texture2D(imageMap, vUv).a;
  if (z <= 0. || z >= 65500. || radius <= 0. || thickness <= 0. || scale <= 0.) {
    gl_FragColor = vec4(1.);
    return;
  }
  vec3 pos = viewPosition(vUv, z);
  vec3 viewDir = normalize(-pos);
  vec3 center = pos + viewDir * (z * .0005);
  vec3 n = viewNormal(texture2D(tNormalMaterial, vUv).rg);

  // Evaluate r188's 5x5 magic square in place. Static jitter, no TAA.
  vec2 p = floor(vUv / pixelSize);
  float index = 1. + 5. * mod(1. - p.x - p.y, 5.) + mod(3. - p.x - 2. * p.y, 5.);
  float rotation = index * (6.283185307 / 25.);
  float jitter = fract(52.9829189 * fract(dot(p + 1.5, vec2(.06711056, .00583715))));
  float sum = 0.;
  // r188 default samples=16: three slices, ceil(16/3) steps each way.
  for (int i = 0; i < 3; ++i) {
    float angle = rotation + float(i) * (3.141592654 / 3.);
    vec3 dir = vec3(cos(angle), sin(angle), 0.);
    vec3 bitangent = normalize(cross(dir, viewDir));
    vec3 tangent = cross(bitangent, viewDir);
    vec3 projected = n - bitangent * dot(n, bitangent);
    float weight = length(projected);
    projected /= max(.0001, weight);
    float ns = dot(projected, tangent);
    float nc = clamp(dot(projected, viewDir), 0., 1.);
    float gamma = (ns >= 0. ? 1. : -1.) * acos(nc);
    float h0 = dot(viewDir, cross(projected, bitangent));
    vec2 h = vec2(h0, -h0);
    vec2 reach = .5 * dir.xy * focal * radius / (z * pixelSize);
    for (int j = 0; j < 6; ++j) {
      float t = (float(j) + jitter) / 6.;
      // Match the point-sampled distance with that texel's view ray.
      vec2 offset = floor(reach * t * t + .5) * pixelSize;
      if (dot(offset, offset) == 0.) continue;
      h.x = horizon(vUv + offset, center, viewDir, h.x);
      h.y = horizon(vUv - offset, center, viewDir, h.y);
    }
    // Jimenez et al., Eq. 7. The slice tangent faces away from +dir.
    vec2 arc = acos(clamp(h.yx, -1., 1.)) * vec2(2., -2.);
    vec2 integral = -cos(arc - gamma) + nc + arc * ns;
    sum += .25 * weight * (integral.x + integral.y);
  }
  gl_FragColor = vec4(pow(clamp(sum / 3., 0., 1.), scale));
}`;

// Filter visibility only. Fold the final multiply into the vertical pass.
const blur = (composite) => `
uniform sampler2D tViewDepth;
uniform vec2 axis;
uniform float radius;
${composite ? 'uniform sampler2D tColor;' : ''}
void main() {
  float z = texture2D(tViewDepth, vUv).a;
  float sum = 0.;
  float total = 0.;
  for (int i = -2; i <= 2; ++i) {
    float x = float(i);
    vec2 uv = vUv + axis * x;
    float dz = abs(texture2D(tViewDepth, uv).a - z);
    float w = exp(-.5 * x * x - 2. * dz / max(.0001, radius));
    sum += w * texture2D(imageMap, uv).r;
    total += w;
  }
  float ao = sum / max(total, .0001);
  ${composite ? 'gl_FragColor = texture2D(tColor, vUv) * vec4(vec3(ao), 1.);' : 'gl_FragColor = vec4(ao);'}
}`;

export class GTAOPass {
  isGTAOPass = true;
  enabled = true;
  #geometry = new PlaneGeometry(2, 2);
  #targets = [0, 1].map(
    () => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false }),
  );
  #passes;
  constructor(scene, camera, { radius = 0.25, thickness = 1, scale = 1 } = {}) {
    this.scene = scene;
    this.camera = camera;
    this.radius = radius;
    this.thickness = thickness;
    this.scale = scale;
    const value = (value) => ({ value });
    const depth = value(null);
    const range = value(radius);
    const filter = (uniforms, shader) => fullscreen(this.#geometry, uniforms, shader, true);
    this.#passes = [
      filter(
        {
          imageMap: depth,
          tNormalMaterial: value(null),
          radius: range,
          thickness: value(thickness),
          scale: value(scale),
          focal: value(new Vector2()),
          pixelSize: value(new Vector2()),
        },
        horizons,
      ),
      ...this.#targets.map((target, i) =>
        filter(
          {
            imageMap: value(target.texture),
            tViewDepth: depth,
            axis: value(new Vector2()),
            radius: range,
            ...(i ? { tColor: value(null) } : {}),
          },
          blur(i === 1),
        ),
      ),
    ];
  }
  prepare(world) {
    const camera = world.camera;
    if (
      this.scene !== world.scene ||
      this.camera !== camera ||
      camera.view?.enabled ||
      camera.filmOffset
    )
      throw Error('GTAOPass requires the same scene and centered perspective camera');
    if (![this.radius, this.thickness, this.scale].every((x) => Number.isFinite(x) && x >= 0))
      throw RangeError('Expected finite nonnegative GTAO radius, thickness and scale');
  }
  render(renderer, destination, input, camera, data) {
    const { width, height } = input;
    const [ao, horizontal, vertical] = this.#passes;
    const u = ao.mesh.material.uniforms;
    const projection = this.camera.projectionMatrix.elements;
    u.focal.value.set(projection[0], projection[5]);
    u.pixelSize.value.set(1 / width, 1 / height);
    u.radius.value = this.radius;
    u.thickness.value = this.thickness;
    u.scale.value = this.scale;
    horizontal.mesh.material.uniforms.axis.value.set(1 / width, 0);
    vertical.mesh.material.uniforms.axis.value.set(0, 1 / height);
    u.imageMap.value = data.depth;
    u.tNormalMaterial.value = data.normalMaterial;
    vertical.mesh.material.uniforms.tColor.value = input.texture;
    try {
      for (const t of this.#targets) t.setSize(width, height);
      for (const [i, pass] of this.#passes.entries()) {
        renderer.setRenderTarget(this.#targets[i] ?? destination);
        renderer.render(pass.scene, camera);
      }
    } finally {
      u.imageMap.value =
        u.tNormalMaterial.value =
        vertical.mesh.material.uniforms.tColor.value =
          null;
    }
  }
  dispose() {
    for (const t of this.#targets) t.dispose();
    for (const pass of this.#passes) pass.mesh.material.dispose();
    this.#geometry.dispose();
  }
}
