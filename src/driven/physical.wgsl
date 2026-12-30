// MeshPhysicalMaterial, following the three.js r188 ShaderChunks (MIT).
// Film sensitivity from Belcour & Barla, "A Practical Extension to Microfacet
// Theory for the Modeling of Varying Iridescence". Use micrometres for the
// Fourier coefficients so the intermediate terms stay close to unit scale.
fn film_sensitivity(path_nm: f32, shift: vec3f) -> vec3f {
    let phase = 2. * PI * path_nm * 0.001;
    let variance = vec3f(0.0043278, 0.0093046, 0.0066121);
    let position = vec3f(1.6810, 1.7953, 2.2084);
    let weight = vec3f(5.4856, 4.4201, 5.2481);
    var xyz = weight * sqrt(2. * PI * variance) * cos(position * phase + shift)
        * exp(-phase * phase * variance);
    xyz.x += 0.97470 * sqrt(2. * PI * 0.0045282) * cos(2.2399 * phase + shift.x)
        * exp(-0.0045282 * phase * phase);
    let rec709 = mat3x3f(vec3f(3.2404542, -0.9692660, 0.0556434),
        vec3f(-1.5371385, 1.8760108, -0.2040259), vec3f(-0.4985314, 0.0415560, 1.0572252));
    return rec709 * (xyz / 1.0685);
}

fn schlick_weight(cosine: f32) -> f32 {
    return exp2((-5.55473 * cosine - 6.98316) * cosine);
}

// Air to film and film to substrate. The phase flips by PI at the second
// boundary only where the substrate has the lower index of refraction.
fn film_fresnel(nv: f32, thickness: f32, f0: vec3f) -> vec3f {
    let ior = mix(1., maps.film.y, smoothstep(0., 0.03, thickness));
    let cosine = sqrt(max(0., 1. - (1. - nv * nv) / (ior * ior)));
    let top = (ior - 1.) / (ior + 1.);
    let r12 = mix(top * top, 1., schlick_weight(nv));
    let t = 1. - r12;
    let root = sqrt(clamp(f0, vec3f(0.), vec3f(0.9999)));
    let substrate = (1. + root) / (1. - root);
    let bottom = (substrate - ior) / (substrate + ior);
    let r23 = mix(bottom * bottom, vec3f(1.), schlick_weight(cosine));
    let shift = select(vec3f(PI), vec3f(2. * PI), substrate < vec3f(ior));
    let path = 2. * ior * thickness * cosine;
    let bounce = clamp(r12 * r23, vec3f(1.e-5), vec3f(0.9999));
    let dc = t * t * r23 / (1. - bounce);
    let first = (dc - t) * sqrt(bounce);
    let sum = r12 + dc + 2. * first * (film_sensitivity(path, shift)
        + sqrt(bounce) * film_sensitivity(2. * path, 2. * shift));
    return max(sum, vec3f(0.));
}

// The Charlie lobe's directional albedo and its analytic fit for IBL.
fn sheen_albedo(cosine: f32, r: f32) -> f32 {
    let reciprocal = 1. / (r + 0.1);
    let a = -1.9362 + 1.0678 * r + 0.4573 * r * r - 0.8469 * reciprocal;
    let b = -0.6014 + 0.5538 * r - 0.4670 * r * r - 0.1255 * reciprocal;
    return saturate(exp(a * cosine + b));
}

fn sheen_direct(nv: f32, nl: f32, nh: f32, r: f32) -> f32 {
    let inv = 1. / max(1.e-8, r * r);
    let charlie = (2. + inv) * pow(max(1. - nh * nh, 0.0078125), 0.5 * inv) / (2. * PI);
    let neubelt = 1. / max(1., 4. * (nl + nv - nl * nv));
    return charlie * neubelt;
}

// Compute the frame before discard. UV transforms on the direction map
// rotate its coordinates, while its RG vector lives in the normal's frame.
fn authored_frame(n: vec3f, tangent: vec4f) -> mat2x3f {
    let t = tangent.xyz * inverseSqrt(max(1.e-24,dot(tangent.xyz,tangent.xyz)));
    let b = cross(n,t);
    return mat2x3f(t, b * (sign(tangent.w) * inverseSqrt(max(1.e-24, dot(b,b)))));
}

fn brush_frame(world: vec3f, uv: vec2f, n: vec3f, direction: vec2f, tangent: vec4f) -> mat2x3f {
    var st = uv;
    if (maps.normal.u.w != 0. && (u32(maps.controls.w) & 262144u) == 0u) {
        st = transform_uv(uv, maps.normal);
    } else if (maps.coat_normal.u.w != 0.) {
        st = transform_uv(uv, maps.coat_normal);
    }
    let dx = dpdx(st);
    let dy = dpdy(st);
    let px = cross(dpdy(world), n);
    let py = cross(n, dpdx(world));
    if (abs(tangent.w) > 0.5) {
        let d = direction * inverseSqrt(max(1.e-30,dot(direction,direction)));
        return authored_frame(n,tangent) * mat2x2f(d,vec2f(-d.y,d.x));
    }
    let t = px * dx.x + py * dy.x;
    let b = px * dx.y + py * dy.y;
    if (dx.x * dy.y == dx.y * dy.x) { return mat2x3f(); }
    let scale = inverseSqrt(max(1.e-30, max(dot(t,t), dot(b,b)) * dot(direction,direction)));
    let d = direction * scale;
    return mat2x3f(t * d.x + b * d.y, b * d.x - t * d.y);
}

struct PhysicalLayers {
    dielectric_f0: vec3f, // excludes the conductor's share of the base colour
    f90: f32, // grazing reflectance after specular intensity and metalness
    film: vec4f, // blended Fresnel, film strength
    sheen: vec4f, // linear tint, roughness
    sheen_max: f32,
    sheen_view: f32,
    anisotropy: f32,
    frame: mat2x3f,
}

// Smith-correlated visibility and an elliptical GGX distribution.
fn brushed_ggx(p: PhysicalLayers, alpha: f32, v: vec3f, l: vec3f, h: vec3f,
               nv: f32, nl: f32, nh: f32) -> f32 {
    let axes = vec2f(mix(alpha, 1., p.anisotropy * p.anisotropy), alpha);
    let gv = nl * length(vec3f(axes * (v * p.frame), nv));
    let gl = nv * length(vec3f(axes * (l * p.frame), nl));
    let scaled = vec3f((h * p.frame) / axes, nh);
    let denom = max(1.e-10, dot(scaled, scaled));
    let distribution = 1. / (PI * axes.x * axes.y * denom * denom);
    return distribution * 0.5 / max(1.e-6, gv + gl);
}

fn reflection_normal(p: PhysicalLayers, n: vec3f, v: vec3f, rough: f32) -> vec3f {
    if (p.anisotropy == 0.) { return n; }
    let b = p.frame[1];
    let bent = cross(cross(b, v), b);
    let weight = 1. - p.anisotropy * (1. - rough);
    if (dot(bent, bent) <= 1.e-15) { return n; }
    return normalize(mix(normalize(bent), n, weight * weight * weight * weight));
}
