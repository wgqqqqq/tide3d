struct View {
    clip: mat4x4f,
    eye: vec4f,
    settings: vec4f,
    shadow_clip: array<mat4x4f,12>,
    // Per light: first layer + 1, viewport size, bias, normal bias;
    // strength, PCF radius, number of faces, reserved.
    shadow_params: array<array<vec4f,2>,9>,
    projector_clip: mat4x4f,
    environment: vec4f,
    fog:vec4f, fog_end:vec4f,
    // External scene graph overrides. sky.w is zero for native App lighting.
    sky: vec4f, ground: vec4f, ortho: vec4f,
    projector:vec4f, // 1-based light slot, projected texture Y mode, sky Y sign and intensity
    receivers: array<vec4u,2>,
    vertex_colors: array<vec4u,2>,
    options: array<vec4u,64>,
    material_view: array<vec4u,64>,
    clipping: array<vec4f,32>,
    hemisphere: array<vec4f,3>,
    point_decay: array<vec4f,2>, // zero selects inverse square, otherwise exponent + 1
    dynamic_count: vec4u,
    dynamic_points: array<array<vec4f,2>,64>, // position/range, radiance/decay
    node_program: array<vec4f,128>,
    coverage: array<vec4u,8>, // packed material flags, eight nibbles per word
    atmosphere: Atmosphere,
}
struct PointSource {
    position_range: vec4f,
    radiance: vec4f,
}
struct SpotCone {
    axis: vec4f, // target-to-light unit direction, cos(outer half-angle)
    cone: vec4f, // cos(inner half-angle), distance exponent, isSpot, reserved
}
struct MaterialRow {
    base: vec3f,
    metallic: f32,
    emission: vec3f,
    roughness: f32,
    flags: vec4u,
}
struct Illumination {
    ambient: vec3f,
    count: u32,
    sun: vec3f,
    use_studio: u32,
    direction: vec4f,
    points: array<PointSource,8>,
    cones: array<SpotCone,8>,
    materials: array<MaterialRow,256>,
    dfg: array<vec4u,64>,
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> lighting: Illumination;
@group(0) @binding(2) var sun_depth: texture_depth_2d_array;
@group(0) @binding(10) var shadow_sampler: sampler_comparison;
@group(0) @binding(3) var source_cube: texture_cube<f32>;
@group(0) @binding(4) var reflection_map: texture_cube<f32>;
@group(0) @binding(6) var spot_map: texture_2d<f32>;
@group(0) @binding(7) var transmission_source: texture_2d<f32>;
@group(0) @binding(8) var linear_sky: texture_2d<f32>;
@group(0) @binding(5) var<uniform> caster: mat4x4f;
// Bindings 0..3 of group 2 are used only by the compute pipelines.
@group(2) @binding(4) var base_map: texture_2d<f32>;
@group(2) @binding(5) var base_sampler: sampler;
@group(2) @binding(12) var probe_sampler: sampler;
// Binding 6 is the depth pyramid in the compute shader.
@group(2) @binding(7) var metal_map: texture_2d<f32>;
@group(2) @binding(8) var normal_map: texture_2d<f32>;
@group(2) @binding(9) var rough_map: texture_2d<f32>;
struct MapTransform {
    u: vec4f, // affine row + wrap (low 2 bits) and filter settings
    v: vec4f, // negative wrap flips the image vertically
}
struct SurfaceMaps {
    controls: vec4f, // normalScale.xy, shared rough/metal sample, coat and map flags
    base: MapTransform,
    rough: MapTransform,
    metal: MapTransform,
    normal: MapTransform,
    emission: MapTransform,
    emissive_options: vec4f, // nearest, sRGB view, reuse base, occlusion intensity
    ao: MapTransform,
    phong: vec4f, // specular.rgb, shininess+1. Physical uses x for dispersion with w=0.
    coat_normal: MapTransform,
    factor_a: MapTransform,
    factor_b: MapTransform,
    alpha: MapTransform,
    physical: vec4f, // coat normal scale xy, transmission, IOR
    specular: vec4f, // linear specular rgb and intensity
    attenuation: vec4f, // linear absorption tint and reciprocal distance
    volume: vec4f, // thickness, nearest alpha, factor masks for slots 6 and 7
    film: vec4f, // strength, IOR, minimum and maximum nanometres
    sheen: vec4f, // weighted linear RGB and roughness
    brush: vec4f, // anisotropy vector, factor masks for slots 0 and 1
}
@group(2) @binding(10) var<uniform> maps: SurfaceMaps;
@group(2) @binding(14) var coat_normal_map: texture_2d<f32>;
@group(2) @binding(15) var factor_a_map: texture_2d<f32>;
@group(2) @binding(16) var factor_b_map: texture_2d<f32>;
@group(2) @binding(17) var alpha_map: texture_2d<f32>;
@group(2) @binding(13) var ao_map:texture_2d<f32>;
@group(2) @binding(11) var emission_map: texture_2d<f32>;

@group(2) @binding(18) var rough_sampler: sampler;
@group(2) @binding(19) var metal_sampler: sampler;
@group(2) @binding(20) var normal_sampler: sampler;
@group(2) @binding(21) var emission_sampler: sampler;
@group(2) @binding(22) var ao_sampler: sampler;
@group(2) @binding(23) var coat_sampler: sampler;
@group(2) @binding(24) var factor_a_sampler: sampler;
@group(2) @binding(25) var factor_b_sampler: sampler;
@group(2) @binding(26) var alpha_sampler: sampler;

fn transform_uv(uv: vec2f, t: MapTransform) -> vec2f {
    let p = vec3f(uv, 1.);
    return vec2f(dot(t.u.xyz,p),dot(t.v.xyz,p));
}
fn base_uv(uv: vec2f) -> vec2f {
    if (maps.base.u.w == 0.) { return uv; }
    let st = transform_uv(uv,maps.base);
    return vec2f(st.x, select(st.y,1.-st.y,maps.base.v.w < 0.));
}
// Let the sampler wrap the affine coordinates. Wrapping in the shader
// breaks derivatives on tile seams and picks incorrect mip levels.
fn data_uv(uv: vec2f, t: MapTransform) -> vec2f {
    let st = transform_uv(uv,t);
    return vec2f(st.x,select(st.y,1.-st.y,t.v.w < 0.));
}

fn alpha_sample(uv:vec2f) -> f32 {
    if (maps.alpha.u.w == 0.) { return 1.; }
    return textureSample(alpha_map,alpha_sampler,data_uv(uv,maps.alpha)).g;
}

fn surface_emission(uv: vec2f, texel: vec3f) -> vec3f {
    if (maps.emissive_options.z != 0.) { return texel; }
    if (maps.emission.u.w == 0.) { return vec3f(1.); }
    return textureSample(emission_map,emission_sampler,data_uv(uv,maps.emission)).rgb;
}

struct SurfaceSamples {
    roughness: f32,
    metalness: f32,
    specular: f32,
    ao: f32,
    transmission: f32,
    thickness: f32,
    geometric_roughness: f32,
    coat: f32,
    coat_roughness: f32,
    reflectance: vec4f,
    film: vec2f, // strength, thickness
    sheen: vec4f,
    brush: vec2f,
    frame: mat2x3f,
}

// One hardware sample can supply several properties. Bit order and
// sRGB view flags are documented on BatchRenderer::physical_maps.
fn physical_factors(s:ptr<function,SurfaceSamples>, mask:u32, texel:vec4f) {
    if ((mask & 1u) != 0u) { (*s).coat *= texel.r; }
    if ((mask & 2u) != 0u) { (*s).coat_roughness *= texel.g; }
    if ((mask & 4u) != 0u) { (*s).reflectance.w *= texel.a; }
    if ((mask & 8u) != 0u) { (*s).reflectance *= vec4f(texel.rgb,1.); }
    if ((mask & 16u) != 0u) { (*s).film.x *= texel.r; }
    if ((mask & 32u) != 0u) { (*s).film.y = mix(maps.film.z, maps.film.w, texel.g); }
    if ((mask & 64u) != 0u) { (*s).sheen *= vec4f(texel.rgb,1.); }
    if ((mask & 128u) != 0u) { (*s).sheen.w *= texel.a; }
    if ((mask & 256u) != 0u) {
        let axis = texel.rg * 2. - 1.;
        let d = axis * (texel.b * inverseSqrt(max(1.e-12, dot(axis,axis))));
        (*s).brush = mat2x2f(d,vec2f(-d.y,d.x)) * (*s).brush;
    }
    if ((mask & 512u) != 0u) { (*s).transmission *= texel.r; }
    if ((mask & 1024u) != 0u) { (*s).thickness *= texel.g; }
    if ((mask & 2048u) != 0u) { (*s).roughness = texel.g; }
    if ((mask & 4096u) != 0u) { (*s).metalness = texel.b; }
}

fn surface_factors(uv: vec2f, ao_uv: vec2f, n:vec3f) -> SurfaceSamples {
    let slope = max(abs(dpdx(n)),abs(dpdy(n)));
    let geometry = max(slope.x,max(slope.y,slope.z));
    let coat_bits = u32(maps.controls.w);
    var factors = SurfaceSamples(1.,1.,1.,1.,maps.physical.z,maps.volume.x,geometry,
        f32(coat_bits & 255u)/255., f32((coat_bits >> 8u)&255u)/255.,maps.specular,
        maps.film.xw,vec4f(maps.sheen.rgb,max(0.0001,maps.sheen.w)),maps.brush.xy,mat2x3f());
    if (maps.rough.u.w != 0.) {
        let texel = textureSample(rough_map,rough_sampler,data_uv(uv,maps.rough));
        if (maps.brush.z > 0.) { physical_factors(&factors,u32(maps.brush.z),texel); }
        else if (maps.phong.w > 0.) { factors.specular = texel.r; }
        else { factors.roughness = texel.g; }
        if (maps.controls.z > 0.) { factors.metalness = texel.b; }
    }
    if (maps.metal.u.w != 0. && maps.controls.z == 0.) {
        let texel = textureSample(metal_map,metal_sampler,data_uv(uv,maps.metal));
        if (maps.brush.w > 0.) { physical_factors(&factors,u32(maps.brush.w),texel); }
        else { factors.metalness = texel.b; }
    }
    if (maps.ao.u.w != 0.) {
        factors.ao = textureSample(ao_map,ao_sampler,data_uv(ao_uv,maps.ao)).r;
    }
    if (maps.factor_a.u.w != 0.) {
        physical_factors(&factors,u32(maps.volume.z),textureSample(factor_a_map,factor_a_sampler,data_uv(uv,maps.factor_a)));
    }
    if (maps.factor_b.u.w != 0.) {
        physical_factors(&factors,u32(maps.volume.w),textureSample(factor_b_map,factor_b_sampler,data_uv(uv,maps.factor_b)));
    }
    return factors;
}
// Cotangent frame from the transformed UVs, before image flip and wrapping.
// WebGPU screen Y points down. Correct the screen winding without cancelling
// mirrored UV islands. Keep the geometric normal on collapsed UV triangles.
// Surface gradient from height differences in adjacent screen pixels.
// Screen Y may point in either direction. The determinant restores the sign.
fn height_normal(n:vec3f,world:vec3f,uv:vec2f,front:bool)->vec3f {
    if (maps.normal.u.w==0.) {return n;}
    let st=data_uv(uv,maps.normal);
    let dx=dpdx(st);
    // Match the r188 forward difference in WebGL's positive Y direction.
    let sign_y=select(-1.,1.,bottom_origin);
    let dy=dpdy(st)*sign_y;
    let base=textureSampleGrad(normal_map,normal_sampler,st,dx,dy).r;
    let hx=textureSampleGrad(normal_map,normal_sampler,st+dx,dx,dy).r-base;
    let hy=textureSampleGrad(normal_map,normal_sampler,st+dy,dx,dy).r-base;
    // Unit screen tangents keep bumpScale independent of view distance.
    let tx=dpdx(world);
    let ty=dpdy(world)*sign_y;
    let qx=tx*inverseSqrt(max(1.e-24,dot(tx,tx)));
    let qy=ty*inverseSqrt(max(1.e-24,dot(ty,ty)));
    let px=cross(qy,n);
    let py=cross(n,qx);
    let det=dot(qx,px)*select(-1.,1.,front);
    if(abs(det)<1.e-18){return n;}
    return normalize(n-maps.controls.x*(hx*px+hy*py)/det);
}

fn mapped_normal(n:vec3f, world:vec3f, uv:vec2f, image:texture_2d<f32>, filtering:sampler,
                 transform:MapTransform, strength:vec2f, tangent:vec4f) -> vec3f {
    if (transform.u.w == 0.) { return n; }
    let st = transform_uv(uv,transform);
    let qx = dpdx(world);
    let qy = dpdy(world);
    let sx = dpdx(st);
    let sy = dpdy(st);
    let px = cross(qy,n);
    let py = cross(n,qx);
    let t = px*sx.x + py*sy.x;
    let b = px*sx.y + py*sy.y;
    let len2 = max(dot(t,t),dot(b,b));
    // Image upload orientation affects sampling derivatives, not handedness.
    let flip = vec2f(1.,sign(transform.v.w));
    let value = textureSampleGrad(image,filtering,data_uv(uv,transform),sx*flip,sy*flip).xyz*2.-1.;
    let xy = value.xy*strength;
    var perturbed = n*value.z;
    if (abs(tangent.w) > 0.5) {
        perturbed += authored_frame(n,tangent)*xy;
    } else {
        if (len2 <= 1.e-30 || sx.x*sy.y == sx.y*sy.x) { return n; }
        let scale = sign(dot(qx,px))*inverseSqrt(len2);
        perturbed += t*(xy.x*scale) + b*(xy.y*scale);
    }
    let length2 = dot(perturbed,perturbed);
    if (length2 <= 1.e-16) { return n; }
    return perturbed*inverseSqrt(length2);
}

struct Geometry {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(7) uv: vec2f,
}
// Match raster coverage across the attribute and storage vertex paths.
// A solid instance color must not depend on barycentric interpolation.
struct Surface {
    @invariant @builtin(position) clip: vec4f,
    @location(0) world: vec3f,
    @location(1) normal: vec3f,
    @interpolate(flat) @location(2) color: vec3f,
    @location(3) uv: vec2f,
    @interpolate(flat) @location(4) material: u32,
    @location(5) tint: vec3f,
    @interpolate(flat) @location(6) scale: vec3f,
    @location(7) ao_uv: vec2f,
    @location(8) object_pos: vec3f,
    @location(9) tangent: vec4f,
}
fn material_options(slot: u32) -> u32 {
    return view.options[slot / 4u][slot % 4u];
}
fn material_view(slot:u32) -> u32 {
    return view.material_view[slot/4u][slot%4u];
}
// Three uses the negative half space. Global planes never clip the
// shadow camera. Local planes opt in independently via clipShadows.
fn clipped(world:vec3f, info:u32, shadow:bool)->bool {
    let p=vec4f(world,1.);
    if (!shadow) {
        for (var i=0u;i<u32(view.ortho.w);i++) {
            if (dot(p,view.clipping[i])<0.) {return true;}
        }
    } else if ((info&8u)==0u) {return false;}
    let count=(info>>4u)&63u;
    let first=(info>>10u)&63u;
    let intersection=(info&4u)!=0u;
    for(var i=0u;i<count;i++) {
        let outside=dot(p,view.clipping[first+i])<0.;
        if(outside!=intersection){return outside;}
    }
    return intersection && count!=0u;
}
// Only the WebGL-compatible 4x color pipeline reverses the raster origin.
// Frustum tests, shadow, Hi-Z and refraction projections retain their spaces.
override bottom_origin: bool = false;
// Exclude the TSL interpreter and its dynamically indexed register file
// from ordinary fragments. Shadow cutouts run their own mask program.
override node_material: bool = false;
// Host views without direct sources retain all indirect BRDF layers.
override indirect_only: bool = false;
fn project(v: Geometry, model: mat4x4f, color: u32) -> Surface {
    var world = model * vec4f(v.position, 1.);
    let x = model[0].xyz;
    let y = model[1].xyz;
    let z = model[2].xyz;
    let yz = cross(y,z);
    let cofactor = mat3x3f(yz, cross(z,x), cross(x,y));
    var normal = v.normal;
    let slot = color >> 24u;
    let options = material_options(slot);
    let mask = view.vertex_colors[slot / 128u][(slot / 32u) % 4u];
    var tint = vec3f(1.);
    var uv = v.uv;
    var ao_uv = v.uv;
    var tangent = vec4f(0.);
    if ((mask & (1u << (slot % 32u))) != 0u) {
        if (abs(normal.x) >= 2.5) {
            // The sign encodes the normal hemisphere. An offset of eight
            // carries AO UV1 as UNORM12x2, four carries linear RGB8.
            let secondary = abs(normal.x) > 6.;
            let hemisphere = sign(normal.x);
            var xy = normal.xy - vec2f(4.*hemisphere,0.);
            let word = u32(normal.z);
            if (secondary) {
                let encoded = u32(round((abs(normal.x)-8.)*0.25));
                let tile_u = select(f32(encoded/2u), -1.-f32(encoded/2u), (encoded&1u)!=0u);
                let tile_v = round(normal.y*0.25);
                xy = normal.xy - vec2f((8.+4.*f32(encoded))*hemisphere,4.*tile_v);
                ao_uv = vec2f(tile_u,tile_v) + vec2f(vec2u(word & 4095u, word >> 12u)) / 4095.;
            } else {
                tint = unpack4x8unorm(word).rgb;
            }
            normal = vec3f(xy,hemisphere*sqrt(max(0.,1.-dot(xy,xy))));
        } else {
            // The two otherwise unused UV lanes contain exact 24-bit integers.
            // Decode linear RGB16 before perspective interpolation.
            let words = vec2u(v.uv);
            let blue = (words.x >> 16u) | ((words.y >> 16u) << 8u);
            tint = vec3f(vec3u(words & vec2u(65535u), blue)) / 65535.;
            uv = vec2f(0.);
        }
        if ((options & 0x80000000u) != 0u) { tint *= 4.; }
    } else if (normal.z >= 8388608. && abs(normal.x) >= 2.5) {
        // An uncoloured vertex can carry an octahedral tangent and its sign.
        let word = u32(normal.z);
        let oct = vec2f(vec2u(word & 2047u,(word >> 11u) & 2047u)) * (2. / 2047.) - 1.;
        let third = 1. - abs(oct.x) - abs(oct.y);
        let dir = vec3f(oct + sign(oct)*min(0.,third), third);
        let transformed = mat3x3f(x,y,z)*dir;
        tangent = vec4f(transformed * inverseSqrt(max(1.e-24,dot(transformed,transformed))),
            select(1.,-1.,(word & 0x400000u) != 0u));
        let xy = normal.xy - vec2f(4.*sign(normal.x),0.);
        normal = vec3f(xy,sign(normal.x)*sqrt(max(0.,1.-dot(xy,xy))));
    }
    // MeshNormalMaterial uses primitive facing, including the winding
    // reversal of mirrored meshes. Its cofactor already carries that sign.
    let normal_debug = (material_view(slot) & 3u) == 1u;
    var n = cofactor * normal * select(-1.,1.,normal_debug || dot(x,yz) >= 0.);
    // r188 normal_vertex normalizes before interpolation. Otherwise a
    // nonuniform instance scale biases the result toward longer normals.
    n *= inverseSqrt(max(1.e-24,dot(n,n)));
    let info=material_view(slot);
    if ((info&0x00800003u)==0x00800000u) {
        let inputs=NodeInputs(v.position,world.xyz,n,uv,vec4f(0.),vec4f(0.),true);
        let displaced=node_surface(info,inputs,0.,0.,false,false,vec4f(0.),true);
        world=model*vec4f(displaced.position,1.);
    }
    var clip = view.clip * world;
    if (bottom_origin) { clip.y = -clip.y; }
    if ((options & 0x02000000u) != 0u) {
        clip.z = clip.w;
        if ((material_view(slot)&3u)>=2u) { n=normal; }
    }
    return Surface(clip, world.xyz, n, unpack4x8unorm(color).rgb, uv, slot, tint, vec3f(length(x),length(y),length(z)), ao_uv, v.position,tangent);
}
@vertex
fn direct(v: Geometry, @location(2) x:vec4f, @location(3) y:vec4f,
          @location(4) z:vec4f, @location(5) t:vec4f, @location(6) color:u32) -> Surface {
    return project(v,mat4x4f(x,y,z,t),color);
}

@vertex
fn cast_shadow(v: Geometry, @location(2) x:vec4f, @location(3) y:vec4f,
               @location(4) z:vec4f, @location(5) t:vec4f) -> @builtin(position) vec4f {
    return caster*(mat4x4f(x,y,z,t)*vec4f(v.position,1.));
}

struct ShadowSurface {
    @builtin(position) clip: vec4f,
    @location(0) uv: vec2f,
    @interpolate(flat) @location(1) options: u32,
    @location(2) world: vec3f,
    @interpolate(flat) @location(3) surface_flags: u32,
    @location(4) normal: vec3f,
    @location(5) object_pos: vec3f,
}
@vertex
fn cast_cutout(v: Geometry, @location(2) x:vec4f, @location(3) y:vec4f,
               @location(4) z:vec4f, @location(5) t:vec4f, @location(6) color:u32) -> ShadowSurface {
    let s=project(v,mat4x4f(x,y,z,t),color);
    return ShadowSurface(caster*vec4f(s.world,1.),s.uv,material_options(s.material),s.world,material_view(s.material),s.normal,s.object_pos);
}

@fragment
fn shadow_cutout(s:ShadowSurface, @builtin(front_facing) front:bool) {
    let texel = textureSample(base_map,base_sampler,map_uv(base_uv(s.uv),s.options));
    let inputs = node_inputs(s.object_pos,s.world,normalize(s.normal),s.uv,texel,front);
    let nodes = node_surface(s.surface_flags,inputs,1.,1.,true,false,vec4f(0.),false);
    let mask = coverage(s.options,nodes.base.a*alpha_sample(s.uv));
    if (!nodes.visible || mask.x < mask.y || clipped(s.world,s.surface_flags,true)) { discard; }
}

// Shadow coverage is independent of the eye frustum. Outside the map, keep
// full direct lighting. Filter comparisons instead of averaging depth.
fn sunlight(world:vec3f, bias:f32)->f32 {
    var visibility=0.;
    var remaining=1.;
    for(var layer=0;layer<3;layer++){
        let clip=view.shadow_clip[layer];
        if (all(clip[0]==vec4f(0.))) { break; }
        let projected=clip*vec4f(world,1.);
        if (projected.w<=0.) {continue;}
        let q=projected.xyz/projected.w;
        let uv=q.xy*vec2f(0.5,-0.5)+0.5;
        if (q.z<=0. || q.z>=1. || any(uv<=vec2f(0.)) || any(uv>=vec2f(1.))) { continue; }
        let size=vec2i(textureDimensions(sun_depth));
        let center=vec2i(uv*vec2f(size));
        var lit=0.;
        for(var y=-1; y<=1; y++) {
            for (var x=-1;x<=1;x++) {
                let xy=clamp(center+vec2i(x,y),vec2i(0),size-1);
                let z=textureLoad(sun_depth,xy,layer,0);
                lit+=select(0.,1.,q.z+bias<=z);
            }
        }
        let edge=min(uv,1.-uv);
        let weight=remaining*smoothstep(0.,0.035,min(edge.x,edge.y));
        visibility+=weight*(lit/9.);
        remaining-=weight;
        if (remaining<=0.) {break;}
    }
    return visibility+remaining;
}

// Select a face separately for every filtered tap. A tap crossing a
// cube edge needs both the adjacent face and its own projected depth.
fn cube_face(d:vec3f) -> u32 {
    let a = abs(d);
    if (a.x >= a.y && a.x >= a.z) { return select(0u, 1u, d.x < 0.); }
    if (a.y >= a.z) { return select(2u, 3u, d.y < 0.); }
    return select(4u, 5u, d.z < 0.);
}

fn light_shadow(s:Surface, shadow_pos:vec3f, n:vec3f, slot:u32, origin:vec3f) -> f32 {
    let params = view.shadow_params[slot][0];
    if (params.x == 0.) { return 1.; }
    let mask = view.receivers[s.material / 128u][(s.material / 32u) % 4u];
    if ((mask & (1u << (s.material % 32u))) == 0u) { return 1.; }
    let filter_params = view.shadow_params[slot][1];
    let first = u32(params.x)-1u;
    let side = params.y;
    let world = shadow_pos + n*params.w;
    let cube = filter_params.z == 6.;
    let direction = world-origin;
    var layer = first;
    if (cube) { layer += cube_face(direction); }
    var p = view.shadow_clip[layer]*vec4f(world,1.);
    if (p.w<=0. || p.z<0. || p.z>p.w || (!cube && any(abs(p.xy)>vec2f(p.w)))) { return 1.; }
    var tangent = vec3f(0.);
    var bitangent = vec3f(0.);
    if (cube) {
        let d = normalize(direction);
        let up = select(vec3f(0.,1.,0.),vec3f(1.,0.,0.),abs(d.y)>.99);
        tangent = normalize(cross(d,up));
        bitangent = cross(d,tangent);
    }
    // Rotate a five-tap disk per fragment. Linear comparison sampling
    // blends four depth tests at each tap, including at sub-texel radii.
    let phase = 6.2831853 * fract(52.982 * fract(dot(s.clip.xy,vec2f(.06711056,.00583715))));
    let extent = f32(textureDimensions(sun_depth).x);
    var radius = filter_params.y;
    var taps = 5u;
    if (filter_params.w > 0.5 && radius > 0.) {
        // Orthographic sun. Search raw depths before filtering comparisons.
        let uv = p.xy/p.w*vec2f(.5,-.5)+.5;
        let z = p.z/p.w+params.z;
        var blockers = 0.;
        var sum = 0.;
        for (var i=0u; i<8u; i++) {
            let angle = phase+f32(i)*2.39996323;
            let delta = vec2f(cos(angle),sin(angle))*sqrt(f32(i)/7.)*radius*.55;
            let tc = vec2i(clamp(uv*side+delta,vec2f(0.),vec2f(side-1.)));
            let d = textureLoad(sun_depth,tc,i32(layer),0);
            if (d < z) { sum+=d; blockers+=1.; }
        }
        if (blockers == 0.) { return 1.; }
        let blocker = sum/blockers;
        radius *= saturate((z-blocker)/max(blocker,.001));
        taps = 16u;
    }
    var visibility = 0.;
    for (var i=0u; i<taps; i++) {
        let angle = phase + f32(i)*2.39996323;
        let offset = vec2f(cos(angle),sin(angle))*sqrt((f32(i)+.5)*select(.2,.0625,taps==16u))*radius/side;
        if (cube) {
            let delta = (tangent*offset.x + bitangent*offset.y)*length(direction);
            layer = first + cube_face(direction + delta);
            p = view.shadow_clip[layer]*vec4f(world + delta, 1.);
        }
        var uv = p.xy/p.w*vec2f(.5,-.5)+.5;
        if (!cube) { uv += offset; }
        let coord = clamp(uv*side,vec2f(.5),vec2f(side-.5))/extent;
        visibility += textureSampleCompareLevel(sun_depth,shadow_sampler,coord,i32(layer),p.z/p.w+params.z);
    }
    return mix(1.,visibility*select(.2,.0625,taps==16u),filter_params.x);
}

fn rotate_probe(d:vec3f)->vec3f{
    let s=view.environment.y;
    let c=view.environment.z;
    return vec3f(d.x*c-d.z*s,d.y,d.z*c+d.x*s);
}

fn linear(s:vec3f) -> vec3f {
    return select(pow((s+0.055)/1.055,vec3f(2.4)), s/12.92, s<=vec3f(0.04045));
}
fn srgb(c:vec3f) -> vec3f {
    return select(pow(c,vec3f(1./2.4))*1.055-0.055, c*12.92, c<=vec3f(0.0031308));
}

// Keep the original studio response for scenes without lighting overrides.
fn studio_light(n: vec3f, v: vec3f, base: vec3f, sun:f32) -> vec3f {
    let key = normalize(vec3f(-0.53,0.78,0.42));
    let fill = normalize(vec3f(0.76,0.48,-0.57));
    let sky = mix(vec3f(0.16,0.125,0.155),vec3f(0.50,0.57,0.70),n.y*0.5+0.5);
    let wrap = max((dot(n,key)+0.16)/1.16,0.);
    let rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
    let back = max(dot(n,fill),0.);
    let diffuse = sky+vec3f(0.78,0.71,0.62)*wrap*sun+vec3f(0.16,0.24,0.40)*back;
    let glint = pow(max(dot(normalize(key+v),n),0.),48.);
    return base*diffuse + vec3f(1.,0.94,0.85)*glint*0.16*sun
        + vec3f(0.55,0.74,1.)*rim*(0.026+0.19*back);
}

const PI = 3.14159265;

fn pow5(x: f32) -> f32 {
    let square = x*x;
    return square*square*x;
}

// Bilinear clamp-to-edge lookup of integrated GGX (roughness, N.V).
// The static table occupies the tail of the lighting uniform, so updates
// of lights and material records never need to resubmit it.
fn dfg_texel(coord: vec2u) -> vec2f {
    let row = lighting.dfg[coord.y*4u + coord.x/4u];
    return unpack2x16unorm(row[coord.x%4u]);
}
fn dfg_lookup(rough: f32, nv: f32) -> vec2f {
    let p = clamp(vec2f(rough,nv)*16.-0.5,vec2f(0.),vec2f(15.));
    let lo = vec2u(p);
    let hi = min(lo+1u,vec2u(15u));
    let t = fract(p);
    return mix(mix(dfg_texel(lo),dfg_texel(vec2u(hi.x,lo.y)),t.x),
               mix(dfg_texel(vec2u(lo.x,hi.y)),dfg_texel(hi),t.x),t.y);
}

// Fdez-Agüera multiple scattering. Evaluate the two interfaces separately
// before mixing by metalness, as the energy correction is nonlinear in F0.
fn reflected_energy(f0: vec3f, f90: f32, dfg: vec2f) -> vec3f {
    let escape = 1. - dfg.x - dfg.y;
    let average = f0+(1.-f0)/21.;
    return (f0*dfg.x+f90*dfg.y)/(1.-escape*average);
}

// Inverse of the roughness sequence used by environment::Filter::bake.
fn probe_lod(rough:f32) -> f32 {
    let r = clamp(rough,0.,1.);
    return r*(2.-r)*view.environment.w;
}

fn hemisphere_fill(direction:vec3f)->vec3f {
    let axis = vec4f(direction,1.);
    return vec3f(dot(view.hemisphere[0],axis),dot(view.hemisphere[1],axis),dot(view.hemisphere[2],axis));
}

fn indirect_radiance(r: vec3f, n: vec3f, rough: f32, half_width: f32) -> vec3f {
    let alpha = rough*rough;
    let direction = mix(r,n,alpha*alpha);
    let lookup = direction*inverseSqrt(max(1.e-12,dot(direction,direction)));
    // Filter the sky/ground step over the GGX lobe. On polished surfaces
    // also integrate across the pixel footprint to avoid a jagged horizon.
    let t = 2.*alpha/(1.+alpha);
    let y = clamp(lookup.y,-1.,1.);
    let width2 = t*t*(1.-y*y);
    let edges = vec2f(y+half_width,y-half_width);
    let weights = sqrt(edges*edges+width2);
    let blend = clamp(0.5+y/max(2.e-4,weights.x+weights.y),0.,1.);
    var radiance = (lighting.ambient+mix(view.ground.rgb,view.sky.rgb,blend)+hemisphere_fill(lookup))/PI;
    if (view.environment.x>0.) {
        radiance += view.environment.x*textureSampleLevel(reflection_map,probe_sampler,
            rotate_probe(lookup),probe_lod(rough)).rgb;
    }
    return radiance;
}

// Cook-Torrance BRDF times the projected solid angle. GGX normal
// distribution, height-correlated Smith visibility and Schlick Fresnel.
fn ggx(n:vec3f, v:vec3f, l:vec3f, diffuse:vec3f, f0:vec3f, a2:f32,
       compensation:vec3f, layers:PhysicalLayers) -> vec3f {
    let nl = clamp(dot(n,l),0.,1.);
    let nv = clamp(dot(n,v),1.e-4,1.);
    let half_sum = v+l;
    let h = half_sum * inverseSqrt(max(dot(half_sum,half_sum),1.e-12));
    let nh = clamp(dot(n,h),0.,1.);
    let vh = clamp(dot(v,h),0.,1.);
    let k = nh*nh*(a2-1.)+1.;
    let distribution = a2/(PI*k*k);
    let smith_v = nl*sqrt(nv*nv*(1.-a2)+a2);
    let smith_l = nv*sqrt(nl*nl*(1.-a2)+a2);
    let visibility = 0.5/max(smith_v+smith_l,1.e-6);
    // The diffuse layer sees the dielectric interface, while the specular
    // lobe mixes that interface with the conductor before Schlick evaluation.
    let edge = select(pow5(1.-vh),schlick_weight(vh),view.sky.w>0.);
    var fresnel = mix(f0,vec3f(layers.f90),edge);
    let dielectric = mix(layers.dielectric_f0,vec3f(layers.f90),edge);
    var dv = distribution*visibility;
    if (layers.anisotropy > 0.) {
        dv = brushed_ggx(layers,sqrt(a2),v,l,h,nv,nl,nh);
    }
    if (layers.film.w > 0.) { fresnel = mix(fresnel,layers.film.rgb,layers.film.w); }
    var lit = (1.-dielectric)*diffuse/PI + dv*fresnel*compensation;
    if (layers.sheen_max > 0.) {
        let r = layers.sheen.w;
        let energy = 1. - layers.sheen_max * max(layers.sheen_view, sheen_albedo(nl,r));
        lit = lit * energy + layers.sheen.rgb * sheen_direct(nv,nl,nh,r);
    }
    return nl*lit;
}

fn blinn_phong(n:vec3f,v:vec3f,l:vec3f,base:vec3f,strength:f32) -> vec3f {
    let h=(l+v)*inverseSqrt(max(dot(l+v,l+v),1.e-12));
    let gloss=max(maps.phong.w-1.,1.e-4);
    let normalization=(0.5*gloss+1.)*0.25;
    let f=mix(maps.phong.rgb,vec3f(1.),pow5(1.-clamp(dot(h,v),0.,1.)));
    let spec=strength*normalization*f*pow(clamp(dot(n,h),0.,1.),gloss);
    return (base+spec)*(max(dot(n,l),0.)/PI);
}

// Continue cubic samples across cube edges in the dominant face's
// tangent coordinates (three.js r188 backgroundCube, MIT).
fn cube_direction(axis:u32,side:f32,uv:vec2f)->vec3f {
    let d=vec3f(uv*2.-1.,side);
    return select(select(d,d.yzx,axis==1u),d.zxy,axis==0u);
}
fn sky_tap(axis:u32,side:f32,uv:vec2f)->vec3f {
    return textureSampleLevel(source_cube,probe_sampler,cube_direction(axis,side,uv),0.).rgb;
}

// r188 first projects an equirectangular sky onto faces one panorama
// height across. Reconstruct the four neighbouring texels in linear HDR
// without allocating six additional full-resolution faces.
fn panorama_tap(axis:u32,side:f32,uv:vec2f,edge:f32)->vec3f {
    let d=normalize(cube_direction(axis,side,uv));
    let u=atan2(d.z,d.x)/(2.*PI)+0.5;
    let v=clamp(acos(clamp(d.y,-1.,1.))/PI,edge,1.-edge);
    return textureSampleLevel(linear_sky,probe_sampler,vec2f(u,v),0.).rgb;
}
fn panorama_sky(direction:vec3f)->vec3f {
    let a=abs(direction);
    let axis=select(select(1u,2u,a.z>a.y),0u,a.x>max(a.z,a.y));
    let d=direction/a[axis];
    let side=d[axis];
    let size=f32(textureDimensions(linear_sky).y);
    let p=(select(select(d.xy,d.zx,axis==1u),d.yz,axis==0u)*.5+.5)*size-.5;
    let lo=(floor(p)+.5)/size;
    let hi=lo+1./size;
    let t=fract(p);
    let edge=.5/size;
    let x=mix(panorama_tap(axis,side,lo,edge),panorama_tap(axis,side,vec2f(hi.x,lo.y),edge),t.x);
    let y=mix(panorama_tap(axis,side,vec2f(lo.x,hi.y),edge),panorama_tap(axis,side,hi,edge),t.x);
    return mix(x,y,t.y);
}
fn sky_filtered(direction:vec3f)->vec3f {
    let a=abs(direction);
    let axis=select(select(1u,2u,a.z>a.y),0u,a.x>max(a.z,a.y));
    let d=direction/a[axis];
    let side=d[axis];
    let size=f32(textureDimensions(source_cube).x);
    let p=(select(select(d.xy,d.zx,axis==1u),d.yz,axis==0u)*.5+.5)*size-.5;
    let t=fract(p);
    let u=1.-t;
    let w=(1.+t*(3.+t*(3.-2.*t)))/6.;
    let center=floor(p)+.5;
    let lo=(center-u*u*u/(6.*(1.-w)))/size;
    let hi=(center+1.+t*t*t/(6.*w))/size;
    let x=mix(sky_tap(axis,side,lo),sky_tap(axis,side,vec2f(hi.x,lo.y)),w.x);
    let y=mix(sky_tap(axis,side,vec2f(lo.x,hi.y)),sky_tap(axis,side,hi),w.x);
    return mix(x,y,w.y);
}

// Cubic B-spline reconstruction, paired into four bilinear lookups per
// level. The shared probe sampler repeats, so clamp each tap at this mip.
fn transmission_mip(uv:vec2f, level:u32) -> vec3f {
    let size=vec2f(textureDimensions(transmission_source,level));
    let p=uv*size-.5;
    let t=fract(p);
    let u=1.-t;
    let w0=u*u*u/6.;
    let w3=t*t*t/6.;
    let left=w0+(4.+t*t*(3.*t-6.))/6.;
    let right=1.-left;
    let center=floor(p)+.5;
    let lo=clamp(center-w0/left,vec2f(.5),size-.5)/size;
    let hi=clamp(center+1.+w3/right,vec2f(.5),size-.5)/size;
    let lod=f32(level);
    let a=textureSampleLevel(transmission_source,probe_sampler,lo,lod).rgb;
    let b=textureSampleLevel(transmission_source,probe_sampler,vec2f(hi.x,lo.y),lod).rgb;
    let c=textureSampleLevel(transmission_source,probe_sampler,vec2f(lo.x,hi.y),lod).rgb;
    let d=textureSampleLevel(transmission_source,probe_sampler,hi,lod).rgb;
    return mix(mix(a,b,right.x),mix(c,d,right.x),right.y);
}

// Project each wavelength's exit point with the opaque pass camera. Keep
// the original probe fallback outside the screen and apply Beer attenuation
// over the actual world-space distance, including nonuniform object scales.
fn transmission_ray(s:Surface,n:vec3f,v:vec3f,rough:f32,thickness:f32,ior:f32) -> vec3f {
    let travel=refract(-v,n,1./ior)*s.scale*thickness;
    let exit=s.world+travel;
    let p=view.clip*vec4f(exit,1.);
    let blur=rough*clamp(2.*ior-2.,0.,1.);
    var incoming=vec3f(0.);
    if (p.w>0. && all(abs(p.xy)<=vec2f(p.w))) {
        let uv=p.xy/p.w*vec2f(.5,select(-.5,.5,bottom_origin))+.5;
        let last=textureNumLevels(transmission_source)-1u;
        let lod=min(f32(last),log2(f32(textureDimensions(transmission_source).x))*blur);
        let level=u32(lod);
        incoming=transmission_mip(uv,level);
        if (lod>f32(level)) {
            incoming=mix(incoming,transmission_mip(uv,level+1u),fract(lod));
        }
    } else if (view.environment.x>0.) {
        let d=rotate_probe(normalize(exit-view.eye.xyz));
        incoming=textureSampleLevel(reflection_map,probe_sampler,d,probe_lod(blur)).rgb*view.environment.x;
    }
    let optical_depth=length(travel)*maps.attenuation.w;
    return incoming*pow(max(maps.attenuation.rgb,vec3f(1.e-8)),vec3f(optical_depth));
}

fn transmit_scene(s:Surface,n:vec3f,v:vec3f,rough:f32,thickness:f32) -> vec3f {
    let ior=maps.physical.w;
    let spread=(ior-1.)*.025*maps.phong.x;
    let center=transmission_ray(s,n,v,rough,thickness,ior);
    if (spread<=0.) { return center; }
    let red=transmission_ray(s,n,v,rough,thickness,max(1.,ior-spread));
    let blue=transmission_ray(s,n,v,rough,thickness,ior+spread);
    return vec3f(red.r,center.g,blue.b);
}

// Jimenez et al. (2016) multi-bounce visibility, as used by r188.
// Light-coloured cavities return indirect energy in their albedo colour.
fn bounce_visibility(x:f32,albedo:vec3f)->vec3f {
    let a=2.0404*albedo-vec3f(.3324);
    let b=vec3f(.6417)-4.7951*albedo;
    let c=2.7552*albedo+vec3f(.6903);
    return max(vec3f(x),((x*a+b)*x+c)*x);
}
fn specular_visibility(nv:f32,visibility:f32,rough:f32)->f32 {
    return clamp(pow(max(nv+visibility,0.),exp2(-16.*rough-1.))-1.+visibility,0.,1.);
}

fn standard(s:Surface, shadow_pos:vec3f, samples:SurfaceSamples, n:vec3f, coat_n:vec3f, v:vec3f, albedo:vec3f, emissive_texel:vec3f, half_width:f32, direct_gain:vec3f, indirect_gain:vec3f, planar:f32) -> vec3f {
    var m = lighting.materials[s.material];
    m.emission *= emissive_texel;
    let base = albedo*m.base;
    let surface_flags=material_view(s.material);
    let mode=surface_flags&3u;
    if (mode==1u) {
        // Rows of the projected view encode the viewing axes. Remove
        // the perspective centre offset before normalising the X axis.
        let rows=transpose(view.clip);
        let back=normalize(select(-rows[3].xyz,view.ortho.xyz,dot(view.ortho.xyz,view.ortho.xyz)>0.));
        let right=normalize(rows[0].xyz-dot(rows[0].xyz,back)*back);
        let up=cross(back,right);
        let image=vec3f(dot(n,right),dot(n,up),dot(n,back))*0.5+0.5;
        // The normal debug shader outputs raw components without display encoding.
        return select(linear(image),image,view.settings.w>1.5);
    }
    if (m.flags.x == 1u) { return base + m.emission; }
    if (m.flags.x == 2u) {
        let sky = linear(unpack4x8unorm(m.flags.y).bgr);
        let ground = linear(unpack4x8unorm(m.flags.z).bgr);
        let irradiance = mix(ground, sky, n.y*0.5+0.5) * bitcast<f32>(m.flags.w);
        return base * irradiance / PI + m.emission;
    }
    let host = indirect_only || view.sky.w>0.;
    let ambient = lighting.ambient + mix(view.ground.rgb,view.sky.rgb,n.y*0.5+0.5) + hemisphere_fill(n);
    var sun = vec3f(0.);
    if (!indirect_only) {
        sun = lighting.sun;
        if (host) { sun *= light_shadow(s,shadow_pos,n,0u,vec3f(0.)); }
        else { sun *= sunlight(s.world,-0.00035); }
    }
    let phong=maps.phong.w>0.;
    let toon = m.flags.x==3u;
    m.roughness *= samples.roughness;
    m.metallic *= samples.metalness;
    let glass=samples.transmission;
    let diffuse = base*(1.-m.metallic)*(1.-glass);
    var dielectric_f0 = vec3f(0.04);
    if (maps.physical.w>0.) {
        let ratio=(maps.physical.w-1.)/(maps.physical.w+1.);
        dielectric_f0=min(vec3f(1.),samples.reflectance.rgb*(ratio*ratio))*samples.reflectance.w;
    }
    let f0 = mix(dielectric_f0,base,m.metallic);
    let f90 = select(1.,mix(samples.reflectance.w,1.,m.metallic),maps.physical.w>0.);
    let rough = select(max(m.roughness,0.08),
        min(1.,max(0.045,m.roughness)+samples.geometric_roughness),host);
    let alpha = rough*rough;
    let a2 = alpha*alpha;
    let lambert = m.flags.x==4u;
    let nv = clamp(dot(n,v),0.,1.);
    var dfg = vec2f(1.,0.);
    if (host && !toon && !lambert && !phong) {
        dfg = dfg_lookup(rough,nv);
    }
    let compensation = 1.+f0*(1./(dfg.x+dfg.y)-1.);
    var layers: PhysicalLayers;
    layers.dielectric_f0 = select(f0,dielectric_f0,host);
    layers.f90 = f90;
    var indirect_dielectric = dielectric_f0;
    var indirect_metal = base;
    if (samples.film.x > 0. && samples.film.y > 0.) {
        let film_d = film_fresnel(nv,samples.film.y,dielectric_f0);
        let film_m = film_fresnel(nv,samples.film.y,base);
        layers.film = vec4f(mix(film_d,film_m,m.metallic),samples.film.x);
        // Invert Schlick separately for both substrates before integrating
        // the indirect dielectric and metallic multiple-scattering terms.
        let edge = min(0.9999, pow5(1.-nv));
        indirect_dielectric = mix(dielectric_f0,(film_d-edge)/(1.-edge),samples.film.x);
        indirect_metal = mix(base,(film_m-edge)/(1.-edge),samples.film.x);
    }
    layers.sheen = samples.sheen;
    layers.sheen_max = max(samples.sheen.r,max(samples.sheen.g,samples.sheen.b));
    if (layers.sheen_max > 0.) {
        layers.sheen_view = sheen_albedo(nv,samples.sheen.w);
    }
    if (any(samples.frame[0] != vec3f(0.)) && any(samples.frame[1] != vec3f(0.))) {
        layers.anisotropy = saturate(length(samples.brush));
        layers.frame = samples.frame;
    }
    let coat = samples.coat;
    let coat_rough = min(1.,max(0.045, samples.coat_roughness) + samples.geometric_roughness);
    let coat_a2 = coat_rough*coat_rough*coat_rough*coat_rough;
    let coat_f0=vec3f(0.04);
    let coat_nv=clamp(dot(coat_n,v),0.,1.);
    let coat_f=0.04+0.96*schlick_weight(coat_nv);
    var coat_layers: PhysicalLayers;
    coat_layers.dielectric_f0 = coat_f0;
    coat_layers.f90 = 1.;
    var top = vec3f(0.);
    var color = m.emission;
    if (phong) {
        color += base*ambient/PI + sun*blinn_phong(n,v,lighting.direction.xyz,base,samples.specular);
    } else if (toon) {
        let band=select(0.7,1.,dot(n,lighting.direction.xyz)>0.4);
        color += base*(ambient+sun*band)/PI;
    } else if (lambert) {
        color += base*(select(ambient,ambient/PI,host) + sun*max(0.,dot(n,lighting.direction.xyz))/PI);
        if(view.environment.x>0.){
            color += base*view.environment.x*textureSampleLevel(reflection_map,probe_sampler,rotate_probe(n),view.environment.w).rgb;
        }
    } else if (!indirect_only) {
        color += sun*ggx(n,v,lighting.direction.xyz,diffuse,f0,a2,compensation,layers);
        if(coat>0.){ top += sun*ggx(coat_n,v,lighting.direction.xyz,vec3f(0.),coat_f0,coat_a2,vec3f(1.),coat_layers); }
    }
    for (var i=0u; !indirect_only && i<lighting.count+view.dynamic_count.x; i++) {
        var point: PointSource;
        var beam: SpotCone;
        var decay: f32;
        if (i<lighting.count) {
            point=lighting.points[i];
            beam=lighting.cones[i];
            decay=view.point_decay[i/4u][i%4u];
        } else {
            let p=view.dynamic_points[i-lighting.count];
            point=PointSource(p[0],vec4f(p[1].rgb,0.));
            decay=select(p[1].w+1.,0.,p[1].w==2.);
        }
        // Host constant slots are additional suns. A native constant
        // point still has a position and retains range clipping.
        let delta = select(point.position_range.xyz-s.world,point.position_range.xyz,host && point.radiance.w>0.);
        let d2 = dot(delta,delta);
        let limit = point.position_range.w;
        var fade = 1.;
        if (limit > 0.) {
            if (d2 >= limit*limit) { continue; }
            let t = d2/(limit*limit);
            fade = 1.-t*t;
        }
        let l = delta*inverseSqrt(max(d2,1.e-12));
        var attenuation = fade*fade*select(1./max(d2,1.e-4),1.,point.radiance.w>0.);
        if (decay>0.) {
            attenuation = fade*fade / max(0.01,pow(max(d2,1.e-12), 0.5*(decay-1.)));
        }
        if (beam.cone.z > 0.) {
            let cosine = dot(l, beam.axis.xyz);
            let outer = beam.axis.w;
            if (cosine < outer) { continue; }
            // A zero penumbra is a hard edge. smoothstep(x,x,t) is undefined.
            var weight = 1.;
            if (beam.cone.x > outer) {
                weight = smoothstep(outer, beam.cone.x, cosine);
            }
            let distancePower = pow(max(d2,1.e-12), 0.5*beam.cone.y);
            attenuation = weight*fade*fade / max(distancePower,0.01);
            if (f32(i)+1.==view.projector.x) {
                if (view.projector.y>0.) {
                    let p=view.projector_clip*vec4f(s.world,1.);
                    if (p.w>0. && all(abs(p.xy)<vec2f(p.w)) && p.z>0. && p.z<p.w) {
                        let uv=p.xy/p.w*vec2f(.5,select(.5,-.5,view.projector.y==1.))+.5;
                        point.radiance *= vec4f(textureSampleLevel(spot_map,probe_sampler,uv,0.).rgb,1.);
                    }
                }
            }
        }
        if (host && i<lighting.count) { attenuation *= light_shadow(s,shadow_pos,n,i+1u,point.position_range.xyz); }
        if (phong) {
            color += point.radiance.rgb*attenuation*blinn_phong(n,v,l,base,samples.specular);
        } else if (toon) {
            let band=select(0.7,1.,dot(n,l)>0.4);
            color += point.radiance.rgb*attenuation*base*(band/PI);
        } else if (lambert) {
            color += point.radiance.rgb*attenuation*base*(max(0.,dot(n,l))/PI);
        } else {
            color += point.radiance.rgb*attenuation*ggx(n,v,l,diffuse,f0,a2,compensation,layers);
            if(coat>0.){top+=point.radiance.rgb*attenuation*ggx(coat_n,v,l,vec3f(0.),coat_f0,coat_a2,vec3f(1.),coat_layers);}
        }
    }
    if (lambert || toon || phong) { return color; }
    color = m.emission + (color-m.emission)*direct_gain;
    top *= direct_gain;
    if (host) {
        // Our cosine-convolved cube already stores irradiance divided by PI.
        var fill = ambient/PI;
        if (view.environment.x>0.) {
            fill += view.environment.x*textureSampleLevel(reflection_map,probe_sampler,rotate_probe(n),view.environment.w).rgb;
        }
        let dielectric = reflected_energy(indirect_dielectric,f90,dfg);
        let specular = mix(dielectric,reflected_energy(indirect_metal,f90,dfg),m.metallic);
        let radiance_n = reflection_normal(layers,n,v,rough);
        let r = reflect(-v,radiance_n);
        // Occlude indirect light only. Geometry, direct lights, emissive and
        // alpha must remain unchanged when aoMapIntensity changes.
        var ao=vec3f(1.);
        var spec_ao=vec3f(1.);
        var coat_ao=1.;
        var sheen_ao=1.;
        if (maps.ao.u.w!=0.) {
            let visibility=mix(1.,samples.ao,maps.emissive_options.w);
            sheen_ao=visibility;
            ao=bounce_visibility(visibility,base*(1.-m.metallic));
            spec_ao=bounce_visibility(specular_visibility(nv,visibility,rough),f0);
            coat_ao=specular_visibility(coat_nv,visibility,coat_rough);
        }
        let energy = 1. - layers.sheen_max * layers.sheen_view;
        color += indirect_gain*fill*diffuse*(1.-dielectric)*ao*energy;
        var indirect = indirect_radiance(r,radiance_n,rough,half_width);
        if (planar>0. && view.projector.y<0.) {
            // The mirrored camera reverses X. The sampled texture has a top-left origin.
            let clip = view.clip*vec4f(s.world,1.);
            let uv = vec2f(.5)-.5*clip.xy/clip.w;
            let lod = rough*f32(textureNumLevels(spot_map)-1u);
            indirect = mix(indirect,textureSampleLevel(spot_map,probe_sampler,uv,lod).rgb,planar);
        }
        color += indirect_gain*indirect*specular*spec_ao*energy;
        color += indirect_gain*fill*layers.sheen.rgb*layers.sheen_view*sheen_ao;
        if (glass>0.) {
            let transmitted=transmit_scene(s,n,v,rough,samples.thickness);
            let reflected=f0*dfg.x+f90*dfg.y;
            color += transmitted*base*(1.-m.metallic)*glass*(1.-reflected);
        }
        if (coat>0.) {
            let cc = dfg_lookup(coat_rough,coat_nv);
            top += indirect_gain*indirect_radiance(reflect(-v,coat_n),coat_n,coat_rough,half_width)*(0.04*cc.x+cc.y)*coat_ao;
            color = color*(1.-coat*coat_f)+coat*top;
        }
        return color;
    }
    let grazing = pow5(1.-clamp(dot(n,v),0.,1.));
    let specular = mix(f0,max(vec3f(1.-rough),f0),grazing);
    {
        // Approximate a broad sky reflection, blurring the horizon with roughness.
        let ry = reflect(-v,n).y;
        let blur = 0.08 + rough;
        let sky = mix(0.20,1.45,smoothstep(-blur,blur,ry));
        color += lighting.ambient*((0.8+0.2*n.y)*diffuse + sky*specular);
    }
    if (view.environment.x>0.) {
        let irradiance=textureSampleLevel(reflection_map,probe_sampler,rotate_probe(n),view.environment.w).rgb;
        let reflection=textureSampleLevel(reflection_map,probe_sampler,rotate_probe(reflect(-v,n)),probe_lod(rough)).rgb;
        color+=view.environment.x*((1.-specular)*diffuse*irradiance+specular*reflection);
        if(coat>0.){
            top+=view.environment.x*coat_f*textureSampleLevel(reflection_map,probe_sampler,rotate_probe(reflect(-v,n)),probe_lod(coat_rough)).rgb;
            color=color*(1.-coat*coat_f)+coat*top;
        }
    }
    if (view.settings.w>1.5) { return min(color,vec3f(65504.)); }
    // Soft highlight rolloff with a common RGB scale to preserve hue.
    let peak = max(color.x,max(color.y,color.z));
    let shoulder = 0.75+0.25*(1.-exp(-4.*max(peak-0.75,0.)));
    return color*min(1.,shoulder/max(peak,0.0001));
}

// The sampler repeats. Clamping at half a texel replicates edge texels
// under bilinear filtering without adding a separate sampler per axis.
fn map_uv(uv: vec2f, options:u32) -> vec2f {
    let half_texel = 0.5 / vec2f(textureDimensions(base_map));
    let edges = (vec2u(options) & vec2u(0x10000000u,0x20000000u)) != vec2u(0u);
    return select(uv,clamp(uv,half_texel,1.-half_texel),edges);
}
fn coverage(options:u32, sample_alpha:f32) -> vec2f {
    let opacity = f32(255u - ((options >> 8u) & 255u)) / 255.;
    let cutoff = f32((options >> 16u) & 255u) / 255.;
    return vec2f(sample_alpha*opacity,cutoff);
}

// Stephen Hill's RRT/ODT fit with the three.js viewing exposure.
// Khronos PBR Neutral curve in linear light, before the output transfer.
fn neutral_display(rgb:vec3f,exposure:f32)->vec3f {
    let c=max(rgb*exposure,vec3f(0.));
    let x=min(c.r,min(c.g,c.b));
    let v=c - select(0.04,x-6.25*x*x,x<0.08);
    let p=max(v.x,max(v.y,v.z));
    if(p<0.76){return v;}
    let q=1.-0.0576/(p-0.52);
    return mix(vec3f(q),v*(q/p),1./(1.+0.15*(p-q)));
}

fn aces_display(color: vec3f, exposure: f32) -> vec3f {
    let rgb_to_ap1 = mat3x3f(
        vec3f(0.59719,0.07600,0.02840),
        vec3f(0.35458,0.90834,0.13383),
        vec3f(0.04823,0.01566,0.83777));
    let ap1_to_rgb = mat3x3f(
        vec3f(1.60475,-0.10208,-0.00327),
        vec3f(-0.53108,1.10813,-0.07276),
        vec3f(-0.07367,-0.00605,1.07602));
    let v = rgb_to_ap1 * clamp(color * (exposure / 0.6), vec3f(0.), vec3f(65504.));
    let a = v*(v+0.0245786)-0.000090537;
    let b = v*(0.983729*v+0.432951)+0.238081;
    return saturate(ap1_to_rgb*(a/b));
}

struct OpaqueOutput {
    @location(0) color: vec4f,
    @location(1) radiance: vec4f,
}

@fragment
fn studio(s:Surface, @builtin(front_facing) front:bool) -> @location(0) vec4f {
    return shade_surface(s,front,true,false).color;
}

@fragment
fn capture_opaque(s:Surface, @builtin(front_facing) front:bool) -> @location(0) vec4f {
    return shade_surface(s,front,false,true).radiance;
}

// Display and refraction share material evaluation. Both outputs are
// computed from the same f32 light, before attachment format conversion.
@fragment
fn studio_capture(s:Surface, @builtin(front_facing) front:bool) -> OpaqueOutput {
    return shade_surface(s,front,true,true);
}

fn shade_surface(s:Surface,front:bool,display_output:bool,capture:bool) -> OpaqueOutput {
    let delta = view.eye.xyz-s.world;
    let orthographic = dot(view.ortho.xyz,view.ortho.xyz)>0.;
    let v = normalize(select(delta,view.ortho.xyz,orthographic));
    let n0 = s.normal * inverseSqrt(max(1.e-24,dot(s.normal,s.normal)));
    // Smooth vertex normals can cross the horizon within a front-facing
    // triangle. The normal debug material must not flip at that boundary.
    let outward = select(dot(n0,v)>=0.,front,(material_view(s.material)&3u)==1u);
    let face = cross(dpdx(s.world), dpdy(s.world));
    let face_normal = face * inverseSqrt(max(1.e-32,dot(face,face)));
    // Derivatives reverse handedness for lower-left targets. In either
    // convention flat normals, including back faces, point at the viewer.
    let faceted = select(-face_normal, face_normal, dot(face_normal,v)>=0.);
    let geometry_normal = select(select(-n0,n0,outward),faceted,(material_options(s.material)&4u)!=0u);
    var n:vec3f;
    if ((u32(maps.controls.w)&262144u)!=0u) {
        n=height_normal(geometry_normal,s.world,s.uv,front);
    } else {
        n=mapped_normal(geometry_normal,s.world,s.uv,normal_map,normal_sampler,maps.normal,maps.controls.xy,s.tangent);
    }
    // A clear finish has its own tangent frame, independent of base flakes.
    let coat_n=mapped_normal(geometry_normal,s.world,s.uv,coat_normal_map,coat_sampler,maps.coat_normal,maps.physical.xy,s.tangent);
    // Evaluate the sharp reflection footprint before alpha discard. The
    // finite-width GGX lobe dominates the footprint on rough surfaces.
    let horizon = reflect(-v,n).y;
    let half_width = 0.5*length(vec2f(dpdx(horizon),dpdy(horizon)));
    // Sample before divergent control flow so implicit derivatives stay valid.
    let options = material_options(s.material);
    var samples = surface_factors(s.uv,s.ao_uv,n0);
    if (any(maps.brush.xy != vec2f(0.))) {
        samples.frame = brush_frame(s.world,s.uv,geometry_normal,samples.brush,s.tangent);
    }
    var texel: vec4f;
    if (maps.emissive_options.z == 2.) {
        texel = textureSample(emission_map,emission_sampler,data_uv(s.uv,maps.base));
    } else {
        texel = textureSample(base_map,base_sampler,map_uv(base_uv(s.uv),options));
    }
    let emissive_texel = surface_emission(s.uv,texel.rgb);
    let surface_flags=material_view(s.material);
    var inputs: NodeInputs;
    var direct_gain=vec3f(1.);
    var indirect_gain=vec3f(1.);
    var planar=0.;
    var added_emission=vec3f(0.);
    var shadow_position = s.world;
    var visible = true;
    if (node_material) {
        inputs = node_inputs(s.object_pos,s.world,n0,s.uv,texel,front);
        let nodes = node_surface(surface_flags,inputs,samples.roughness,samples.metalness,false,false,vec4f(0.),false);
        texel = nodes.base;
        samples.roughness = nodes.rough;
        samples.metalness = nodes.metal;
        shadow_position = nodes.shadow_position;
        if (dot(nodes.world_normal,nodes.world_normal)>1.e-10) { n=normalize(nodes.world_normal); }
        direct_gain=nodes.direct_gain;
        indirect_gain=nodes.indirect_gain;
        planar=nodes.planar;
        added_emission=nodes.emission;
        visible = nodes.visible;
    }
    let flags = view.coverage[s.material/32u][(s.material/8u)%4u] >> ((s.material%8u)*4u);
    let a2c = (flags & 1u) != 0u;
    // TSL shapeCircle uses the screen-space footprint of the squared
    // radius. Evaluate derivatives before any non-uniform discard.
    let offset = s.uv * 2. - 1.;
    let radius2 = dot(offset,offset);
    let width = max(fwidth(radius2), 1.e-6);
    if ((flags & 2u) != 0u) {
        texel.a = select(select(0.,1.,radius2<=1.),
            1.-smoothstep(1.-width,1.+width,radius2),a2c);
        if ((flags & 4u) != 0u) { texel = vec4f(s.uv,0.,texel.a); }
    }
    // A Basic mirror samples ordinary image mips, independently of PBR
    // roughness. Evaluate the footprint before any coverage rejection.
    let mode=surface_flags&3u;
    let ratio=f32(surface_flags>>24u)/255.;
    let reflected=select(reflect(-v,n),refract(-v,n,ratio),mode==3u);
    let ray=select(reflected,n0,(options&0x02000000u)!=0u);
    // Compute the mip footprint on the cube face. A 3D texture gradient
    // does not translate to gradientcube on all Metal backends.
    let face_point=ray/max(max(abs(ray.x),abs(ray.y)),max(abs(ray.z),1.e-6));
    let sky_pixel=max(length(dpdx(v)),length(dpdy(v)));
    let ray_dx=dpdx(face_point);
    let ray_dy=dpdy(face_point);
    let mask = coverage(options,texel.a*alpha_sample(s.uv));
    let delta_alpha = fwidth(mask.x);
    if (!visible) { discard; }
    var opacity = mask.x;
    if (a2c && mask.y > 0.) {
        opacity = smoothstep(mask.y,mask.y+max(1.e-6,delta_alpha),mask.x);
        if (opacity <= 0.) { discard; }
    } else if (mask.x < mask.y) { discard; }
    if ((options&0x02000000u)==0u && clipped(s.world,material_view(s.material),false)) { discard; }
    var alpha = select(1.,opacity,a2c || (options & 32u) != 0u);
    let base = linear(s.color)*s.tint*texel.rgb;
    // Reproject the perspective-correct world position for linear clip W.
    // Fragment position.w has yielded opposite reciprocal conventions across
    // backends. Both packed fog depth and reflection depth need scene units.
    let clip_w = (view.clip * vec4f(s.world,1.)).w;
    // Surface cache for screen-space effects. Keep view normal, linear
    // metalness and roughness in a single four-channel FP16 attachment.
    if (view.settings.w>5.5) {
        let device_depth=vec4f(s.clip.z,0.,0.,1.);
        return OpaqueOutput(device_depth,device_depth);
    }
    if (view.settings.w>4.5) {
        // Screen-space radiance uses the same conductor energy as the IBL path.
        let factors=lighting.materials[s.material];
        let rough=clamp(factors.roughness*samples.roughness,0.045,1.);
        let dfg=dfg_lookup(rough,saturate(dot(n,v)));
        let energy=reflected_energy(saturate(base*factors.base),1.,dfg);
        let data = vec4f(energy,clamp(clip_w,0.,65504.));
        return OpaqueOutput(data,data);
    }
    if (view.settings.w>3.5) {
        let rows=transpose(view.clip);
        let back=normalize(-rows[3].xyz);
        let right=normalize(rows[0].xyz-dot(rows[0].xyz,back)*back);
        let vn=vec3f(dot(n,right),dot(n,cross(back,right)),dot(n,back));
        var oct=vn.xy/max(dot(abs(vn),vec3f(1.)),1.e-6);
        if(vn.z<0.){oct=(1.-abs(oct.yx))*select(vec2f(-1.),vec2f(1.),oct>=vec2f(0.));}
        let factors=lighting.materials[s.material];
        let data = vec4f(oct*0.5+0.5,saturate(factors.metallic*samples.metalness),saturate(factors.roughness*samples.roughness));
        return OpaqueOutput(data,data);
    }
    var color: vec3f;
    if (view.atmosphere.layer.y==1. && (options&0x02000002u)==0x02000002u) {
        color=sky_radiance(view.atmosphere,-v,sky_pixel);
    } else if (view.projector.z==0.5 && (options&0x02000002u)==0x02000002u) {
        color=panorama_sky(s.object_pos)*view.projector.w;
    } else if (view.projector.z<=-2. && (options&0x02000002u)==0x02000002u) {
        // A PMREM already contains the GGX integral. Match r188's
        // backgroundCube shader without a second Gaussian convolution.
        let mip=probe_lod(-2.-view.projector.z);
        color=textureSampleLevel(reflection_map,probe_sampler,s.object_pos,mip).rgb*view.projector.w;
    } else if (view.projector.z>=2. && (options&0x02000002u)==0x02000002u) {
        // Linear prefiltered sky. The sphere's own rotation is independent
        // of the illumination probe, and both passes see the same radiance.
        color=sky_filtered(s.object_pos)*view.projector.w;
    } else if (!indirect_only && mode<2u && s.material == 255u && lighting.use_studio != 0u && view.environment.x==0.) {
        color = studio_light(n,v,base,sunlight(s.world,-0.00035));
    } else {
        // One BRDF call site even after inlining. Basic and Phong envMaps
        // modulate the outgoing light with r188's MultiplyOperation.
        color = standard(s,shadow_position,samples,n,coat_n,v,base,emissive_texel,half_width,direct_gain,indirect_gain,planar)+added_emission;
        if (mode>=2u) {
            let strength=f32((surface_flags>>16u)&255u)/255.;
            let footprint=max(dot(ray_dx,ray_dx),dot(ray_dy,ray_dy));
            let side=f32(textureDimensions(source_cube).x);
            let lod=0.5*log2(max(1.,0.25*side*side*footprint));
            let env=textureSampleLevel(source_cube,probe_sampler,ray,lod).rgb;
            color=mix(color,color*env,strength);
        }
    }
    let depth=select(clip_w,dot(delta,v),orthographic);
    var fog_amount=0.;
    if (view.fog_end.y>0.) {
        let distance_density=depth*view.fog_end.y;
        fog_amount=1.-exp(-distance_density*distance_density);
    } else if(view.fog_end.x>0.) {
        fog_amount=smoothstep(view.fog.w,view.fog_end.x,depth);
    }
    // NodeMaterial.setupFog precedes its tone and output nodes. Built-in
    // WebGL material chunks do the reverse, even in a mixed-material view.
    let node_fog=(flags&6u)==4u;
    if (node_fog && !capture) { color=mix(color,view.fog.xyz,fog_amount); }
    if (node_material && mode==0u && (surface_flags>>31u)!=0u) {
        let shaded = node_surface(surface_flags,inputs,1.,1.,false,true,vec4f(color,alpha),false).base;
        color=shaded.rgb;
        alpha=shaded.a;
    }
    var radiance=vec4f(0.);
    if (capture) {
        var scene=color;
        // Far-depth, back-facing skies have UVs in image row order. The
        // optional linear panorama is always north-first. Reuse the sky
        // mesh's transform, independently of the environment's yaw.
        if (abs(view.projector.z)==1. && (options & 0x02000002u)==0x02000002u) {
            let st=base_uv(s.uv);
            let edge=.5/f32(textureDimensions(transmission_source).y);
            let uv=vec2f(st.x,clamp(select(1.-st.y,st.y,view.projector.z>0.),edge,1.-edge));
            scene=textureSampleLevel(transmission_source,probe_sampler,uv,0.).rgb*view.projector.w;
        }
        radiance=vec4f(min(scene, vec3f(65504.)),alpha);
        if (!display_output) { return OpaqueOutput(vec4f(0.),radiance); }
    }
    if (view.fog_end.z>0. && (options & 1u)==0u && (material_view(s.material)&3u)!=1u) {
        if (view.fog_end.z>3.5) {
            let exposed = max(color*view.fog_end.w,vec3f(0.));
            color = exposed/(1.+exposed);
        } else if (view.fog_end.z>2.5) {
            color = saturate(color*view.fog_end.w);
        } else if (view.fog_end.z>1.5) {
            color = neutral_display(color, view.fog_end.w);
        } else {
            color = aces_display(color, view.fog_end.w);
        }
    }
    // Only opaque RGBA16F depth passes reserve alpha for view-space depth.
    // Leave visibility, alpha test and the transmission capture unchanged.
    let output_alpha=select(alpha,clamp(depth,0.,65504.),view.settings.w>2.5);
    // r188's normal debug shader has neither a fog chunk nor a display
    // transform, including when it feeds a linear postprocessing target.
    let fog = !node_fog && mode != 1u && (options & 0x01000000u) == 0u;
    if (fog && view.sky.w>0. && (view.fog_end.y>0. || view.fog_end.x>0.)) {
        let amount=fog_amount;
        // A floating-point scene attachment is linear. The fullscreen
        // composition pass applies tone mapping and the display transfer later.
        if (view.settings.w>1.5) {
            return OpaqueOutput(vec4f(mix(color,view.fog.xyz,amount),output_alpha),radiance);
        }
        let display=mix(srgb(color),srgb(view.fog.xyz),amount);
        return OpaqueOutput(vec4f(select(display,linear(display),view.settings.w>0.5),output_alpha),radiance);
    }
    if (fog && view.fog_end.x>0.) {
        color=mix(color,view.fog.xyz,smoothstep(view.fog.w,view.fog_end.x,depth));
    }
    return OpaqueOutput(vec4f(select(srgb(color),color,view.settings.w>0.5),output_alpha),radiance);
}
