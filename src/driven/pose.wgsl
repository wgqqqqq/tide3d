// Rest and output use the same two vec4 lanes as the raster vertex buffer.
struct Rest {
    p: vec4f,
    n: vec4f,
    joints: vec4f,
    weights: vec4f,
}
struct Vertex {
    p: vec4f,
    n: vec4f,
}
@group(0) @binding(0) var<storage, read> rest: array<Rest>;
@group(0) @binding(1) var<storage, read> bones: array<mat4x4f>;
@group(0) @binding(2) var<storage, read_write> posed: array<Vertex>;

@compute @workgroup_size(64)
fn deform(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i >= arrayLength(&rest) { return; }
    let v = rest[i];
    let pos = vec4f(v.p.xyz, 1.0);
    let normal = vec4f(v.p.w, v.n.xy, 0.0);
    var p = vec3f(0.0);
    var n = vec3f(0.0);
    for (var k = 0u; k < 4u; k++) {
        let weight = v.weights[k];
        if weight != 0.0 {
            let m = bones[u32(v.joints[k])];
            p += (m * pos).xyz * weight;
            n += (m * normal).xyz * weight;
        }
    }
    if dot(n, n) > 0.0 { n = normalize(n); } else { n = vec3f(0.0, 0.0, 1.0); }
    posed[i] = Vertex(vec4f(p, n.x), vec4f(n.yz, v.n.zw));
}
