// 16 bytes per upright pose. Output must match a packed 68-byte Instance,
// so avoid the implicit padding after a mat4x4 in a storage struct.
struct Instance {
    model: array<f32, 16>,
    color: u32,
}

@group(0) @binding(0) var<storage, read> poses: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> instances: array<Instance>;
@group(0) @binding(2) var<uniform> config: vec2u;

@compute @workgroup_size(64)
fn expand(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i >= config.x { return; }
    let p = poses[i]; // x, z, dx, dz
    instances[i].model = array<f32, 16>(
        -p.w, 0., p.z, 0.,
        0., 1., 0., 0.,
        -p.z, 0., -p.w, 0.,
        p.x, 0., p.y, 1.
    );
    instances[i].color = 0x00ffffffu | (config.y << 24u);
}
