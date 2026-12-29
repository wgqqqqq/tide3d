// Models have a packed 68-byte stride. Operate on raw words so that compact
// edits preserve the original f32 bits, including negative zero.
struct Instance {
    model: array<u32, 16>,
    color: u32,
}

@group(0) @binding(0) var<storage, read_write> words: array<u32>;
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

// Only the current invocation reads and replaces its history. The packet
// and the history tail never overlap, even on a full seed upload.
fn advance(i: u32, mode: u32, color: u32) {
    let base = 4u * config.x + 2u * i;
    let x = instances[i].model[12];
    let z = instances[i].model[14];
    let previous_x = words[base];
    let previous_z = words[base + 1u];
    words[base] = x;
    words[base + 1u] = z;
    if mode == 4u {
        write_pose(i, 4u * i, color);
        return;
    }
    var tag = 5u; // both residuals zero
    if mode == 6u {
        let header = words[i / 3u];
        let shift = 4u * (i % 3u);
        tag = (header >> shift) & 15u;
        if (tag & 3u) == 3u {
            let earlier = header & ((1u << shift) - 1u);
            let escapes = countOneBits(earlier & (earlier >> 1u) & 0x111u);
            let start = (config.x + 2u) / 3u + 4u * ((header >> 12u) + escapes);
            write_pose(i, start, color);
            return;
        }
    }
    instances[i].model[12] = x + x - previous_x + (tag & 3u) - 1u;
    instances[i].model[14] = z + z - previous_z + (tag >> 2u) - 1u;
}

// The packet prefix is one token per slot. Exceptions reference disjoint
// chunk dictionaries. Bitwise additions preserve the exact CPU float bits.
fn packed(i: u32, color: u32) {
    let token = words[i];
    let tag = token >> 30u;
    if tag < 2u {
        let column = 12u + 2u * tag;
        instances[i].model[column] ^= token & 0x3fffffffu;
        return;
    }
    if tag == 2u {
        instances[i].model[12] += u32(extractBits(i32(token), 0u, 15u));
        instances[i].model[14] += u32(extractBits(i32(token), 15u, 15u));
        return;
    }
    let base = words[config.x + (i >> 11u)];
    let at = base + (token & 8191u);
    let dir = base + ((token >> 13u) & 8191u);
    if (token & 0x4000000u) != 0u {
        let delta = i32(words[at]);
        instances[i].model[12] += u32(extractBits(delta, 0u, 16u));
        instances[i].model[14] += u32(extractBits(delta, 16u, 16u));
    } else {
        instances[i].model[12] = words[at];
        instances[i].model[14] = words[at + 1u];
    }
    let dx = words[dir];
    let dz = words[dir + 1u];
    instances[i].model[0] = dz ^ 0x80000000u;
    instances[i].model[2] = dx;
    instances[i].model[8] = dx ^ 0x80000000u;
    instances[i].model[10] = dz ^ 0x80000000u;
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
        case 4u, 5u, 6u: { advance(i, config.y >> 8u, color); }
        case 7u: { packed(i, color); }
        default: { write_pose(i, 4u * i, color); }
    }
}
