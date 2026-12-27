// Linear material factors. The GPU converts the sRGB albedo map when sampled.
struct Camera {
    view_projection: mat4x4f,
    eye: vec4f,
};
struct ObjectData {
    model: mat4x4f,
    normal_matrix: mat4x4f,
    base_color: vec4f,
    factors: vec4f, // metallic, roughness
};
@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<uniform> object: ObjectData;
@group(0) @binding(2) var albedo_map: texture_2d<f32>;
@group(0) @binding(3) var linear_sampler: sampler;

struct Surface {
    @builtin(position) clip: vec4f,
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(2) uv: vec2f,
};
@vertex
fn mesh(@location(0) position: vec3f, @location(1) normal: vec3f,
        @location(2) uv: vec2f) -> Surface {
    let world = object.model * vec4f(position, 1.0);
    let n = (object.normal_matrix * vec4f(normal, 0.0)).xyz;
    return Surface(camera.view_projection * world, world.xyz, n, uv);
}

const PI = 3.14159265;

// Cook-Torrance with GGX distribution, correlated Smith visibility and Schlick Fresnel.
fn light(n: vec3f, v: vec3f, l: vec3f, diffuse: vec3f, f0: vec3f, a2: f32) -> vec3f {
    let h = normalize(v + l);
    let nl = max(dot(n, l), 0.0);
    let nv = max(dot(n, v), 0.0001);
    let nh = clamp(dot(n, h), 0.0, 1.0);
    let vh = clamp(dot(v, h), 0.0, 1.0);
    let k = nh * nh * (a2 - 1.0) + 1.0;
    let distribution = a2 / (PI * k * k);
    let smith_v = nl * sqrt(nv * nv * (1.0 - a2) + a2);
    let smith_l = nv * sqrt(nl * nl * (1.0 - a2) + a2);
    let visibility = 0.5 / max(smith_v + smith_l, 1e-6);
    let fresnel = f0 + (1.0 - f0) * pow(1.0 - vh, 5.0);
    return nl * ((1.0 - fresnel) * diffuse / PI + distribution * visibility * fresnel);
}

// Frame targets are unorm. Apply a soft highlight shoulder before encoding sRGB.
fn display_color(radiance: vec3f) -> vec3f {
    let peak = max(radiance.x, max(radiance.y, radiance.z));
    let shoulder = 0.75 + 0.25 * (1.0 - exp(-4.0 * max(peak - 0.75, 0.0)));
    let rgb = radiance * min(1.0, shoulder / max(peak, 0.0001));
    return select(12.92 * rgb, 1.055 * pow(rgb, vec3f(1.0 / 2.4)) - 0.055, rgb > vec3f(0.0031308));
}

@fragment
fn shade(s: Surface) -> @location(0) vec4f {
    let base = object.base_color.rgb * textureSample(albedo_map, linear_sampler, s.uv).rgb;
    let metal = object.factors.x;
    let roughness = max(object.factors.y, 0.08);
    let alpha = roughness * roughness;
    let diffuse = base * (1.0 - metal);
    let f0 = mix(vec3f(0.04), base, metal);
    let view = normalize(camera.eye.xyz - s.position);

    // Render both sides of thin geometry and handle mirrored transforms.
    let n0 = s.normal * inverseSqrt(max(dot(s.normal, s.normal), 1e-12));
    let n = select(-n0, n0, dot(n0, view) >= 0.0);
    let key = normalize(vec3f(-0.65, 0.81, 0.71));
    let fill = normalize(vec3f(0.92, 0.13, 0.36));
    let rim = normalize(vec3f(0.25, 0.88, -0.74));
    var color = vec3f(3.9, 3.45, 2.9) * light(n, view, key, diffuse, f0, alpha * alpha);
    color += vec3f(0.65, 1.13, 1.82) * light(n, view, fill, diffuse, f0, alpha * alpha);
    color += vec3f(1.3, 2.95, 3.75) * light(n, view, rim, diffuse, f0, alpha * alpha);

    // Hemispheric diffuse and a rough sky reflection keep the shaded side legible.
    let ambient = mix(vec3f(0.18, 0.22, 0.30), vec3f(0.34, 0.42, 0.50), 0.5 + 0.5 * n.y);
    let reflected = reflect(-view, n);
    let sky = mix(vec3f(0.08, 0.15, 0.21), vec3f(0.65, 0.85, 1.0), 0.5 + 0.5 * reflected.y);
    let grazing = pow(clamp(1.0 - dot(n, view), 0.0, 1.0), 5.0);
    color += ambient * diffuse + sky * mix(f0, max(vec3f(1.0 - roughness), f0), grazing);
    return vec4f(display_color(color), 1.0);
}

struct Sky {
    @builtin(position) clip: vec4f,
    @location(0) uv: vec2f,
};
@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> Sky {
    let corner = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[i];
    return Sky(vec4f(corner, 1.0, 1.0), corner * 0.5 + 0.5);
}

@fragment
fn ocean(s: Sky) -> @location(0) vec4f {
    let offset = s.uv - vec2f(0.43, 0.86);
    let glow = exp(-4.5 * dot(offset, offset));
    let depth = mix(vec3f(0.015, 0.065, 0.15), vec3f(0.035, 0.26, 0.375), s.uv.y);
    let grain = fract(52.982 * fract(dot(s.clip.xy, vec2f(0.06711, 0.00584)))) - 0.5;
    return vec4f(depth + glow * vec3f(0.035, 0.20, 0.195) + grain / 255.0, 1.0);
}
