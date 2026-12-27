// Scalar arrays keep vec3 attributes tightly packed at byte offsets 0 and 12.
struct BindVertex {
    position: array<f32, 3>,
    normal: array<f32, 3>,
    joints: vec2u, // four little-endian u16s
    weights: vec4f,
}
struct Vertex {
    position: array<f32, 3>,
    normal: array<f32, 3>,
    uv: vec2f,
}
@group(0) @binding(0) var<storage, read> rest: array<BindVertex>;
@group(0) @binding(1) var<storage, read> palette: array<mat4x4f>;
@group(0) @binding(2) var<storage, read_write> vertices: array<Vertex>;

@compute @workgroup_size(64)
fn deform(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if (i >= arrayLength(&rest)) { return; }
    let v = rest[i];
    let p = vec3f(v.position[0], v.position[1], v.position[2]);
    let n = vec3f(v.normal[0], v.normal[1], v.normal[2]);
    let j = v.joints;
    let m = palette[j.x & 65535u] * v.weights.x +
            palette[j.x >> 16u] * v.weights.y +
            palette[j.y & 65535u] * v.weights.z +
            palette[j.y >> 16u] * v.weights.w;
    let position = (m * vec4f(p, 1.)).xyz;
    let x = m[0].xyz;
    let y = m[1].xyz;
    let z = m[2].xyz;
    // Inverse transpose of the blended matrix, matching CPU cofactor order.
    let yz = cross(y, z);
    let det = dot(x, yz);
    let transformed = (yz * n.x + cross(z, x) * n.y + cross(x, y) * n.z) * sign(det);
    let length2 = dot(transformed, transformed);
    var normal = n;
    if (length2 > 0. && length2 <= 3.4028234e38) {
        normal = transformed * inverseSqrt(length2);
    }
    // The upload initialized UVs. Only update the two animated fields.
    vertices[i].position = array<f32, 3>(position.x, position.y, position.z);
    vertices[i].normal = array<f32, 3>(normal.x, normal.y, normal.z);
}
