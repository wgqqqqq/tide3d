// Models have a packed 68-byte stride. Operate on raw words so that compact
// edits preserve the original f32 bits, including negative zero.
struct Instance {
    model: array<u32, 16>,
    color: u32,
}

@group(0) @binding(0) var<storage, read> words: array<u32>;
@group(0) @binding(1) var<storage, read_write> instances: array<Instance>;
@group(0) @binding(2) var<uniform> config: vec2u;

fn write_pose(i: u32, start: u32, color: u32) {
    let x = words[start];
    let z = words[start + 1u];
    let dx = words[start + 2u];
    let dz = words[start + 3u];
    let nx = dx ^ 0x80000000u;
    let nz = dz ^ 0x80000000u;
    instances[i].model = array<u32, 16>(
        nz, 0u, dx, 0u,
        0u, 0x3f800000u, 0u, 0u,
        nx, 0u, nz, 0u,
        x, 0u, z, 0x3f800000u
    );
    instances[i].color = color;
}

@compute @workgroup_size(64)
fn expand(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i >= config.x { return; }
    let color = 0x00ffffffu | (config.y << 24u);
    switch config.y >> 8u {
        case 1u: { // One word per slot, with optional absolute replacements.
            let token = words[i];
            if token == 0u { return; }
            if (token & 0x80000000u) != 0u {
                write_pose(i, token & 0x7fffffffu, color);
            } else {
                let column = 12u + ((token >> 30u) * 2u);
                instances[i].model[column] ^= token & 0x3fffffffu;
            }
        }
        case 2u: { // One writer per affected slot.
            let start = 5u * i;
            write_pose(words[start], start + 1u, color);
        }
        case 3u: { instances[i].color = color; }
        default: { write_pose(i, 4u * i, color); }
    }
}
