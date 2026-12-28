// Two rows of workgroups, one for the viewer and one for the light.
// One group per 64 instances. Instance is 17 tightly packed u32s (68 bytes).
// A WGSL mat4x4f in a storage struct would round the stride up to 80 bytes.
@group(0) @binding(0) var<uniform> cameras: array<mat4x4f, 2>;
@group(0) @binding(1) var<uniform> counts: vec4u; // instances, groups, output capacity per view, unused
@group(0) @binding(2) var<storage, read> boxes: array<u32>;
@group(0) @binding(3) var<storage, read_write> groups: array<vec4u>;
@group(0) @binding(4) var<storage, read_write> compacted: array<u32>;
@group(0) @binding(5) var<storage, read_write> args: array<vec4u, 2>;
var<workgroup> bits: array<atomic<u32>, 2>;

fn column(i: u32) -> vec3f {
    return bitcast<vec3f>(vec3u(boxes[i], boxes[i+1u], boxes[i+2u]));
}

fn intersects(camera: mat4x4f, i: u32) -> bool {
    // Project the oriented half axes. The camera is orthographic, so w is 1.
    let base = 17u * i;
    let p = (camera * vec4f(column(base+12u), 1.)).xyz;
    let a = (camera * vec4f(column(base), 0.)).xyz;
    let b = (camera * vec4f(column(base+4u), 0.)).xyz;
    let c = (camera * vec4f(column(base+8u), 0.)).xyz;
    let r = 0.5 * (abs(a) + abs(b) + abs(c)) + vec3f(0.00001);
    return all(p+r >= vec3f(-1.,-1.,0.)) && all(p-r <= vec3f(1.));
}

override explicit_mask_clear:bool = false;
@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id: vec3u,
            @builtin(local_invocation_index) lane: u32,
            @builtin(workgroup_id) group: vec3u) {
    if (explicit_mask_clear) {
        if (lane < 2u) { atomicStore(&bits[lane],0u); }
        workgroupBarrier();
    }
    if (id.x < counts.x && intersects(cameras[group.y], id.x)) {
        atomicOr(&bits[lane / 32u], 1u << (lane % 32u));
    }
    workgroupBarrier();
    if (lane == 0u) {
        groups[group.y * counts.y + group.x] = vec4u(atomicLoad(&bits[0]), atomicLoad(&bits[1]), 0u, 0u);
    }
}

// A single invocation scans the small group list in input order, preserving
// draw order even for coplanar boxes. No indirect-first-instance feature needed.
@compute @workgroup_size(1)
fn offsets(@builtin(workgroup_id) group: vec3u) {
    let base = group.y * counts.y;
    var total = 0u;
    for (var i = 0u; i < counts.y; i++) {
        let masks = groups[base+i].xy;
        groups[base+i].z = total;
        total += countOneBits(masks.x) + countOneBits(masks.y);
    }
    args[group.y] = vec4u(36u, total, 0u, 0u);
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id: vec3u,
           @builtin(local_invocation_index) lane: u32,
           @builtin(workgroup_id) group: vec3u) {
    let entry = groups[group.y * counts.y + group.x];
    let mask = entry[lane / 32u];
    let bit = 1u << (lane % 32u);
    if ((mask & bit) == 0u) { return; }
    let rank = countOneBits(mask & (bit - 1u)) + select(0u, countOneBits(entry.x), lane >= 32u);
    let dst = 17u * (group.y * counts.z + entry.z + rank);
    for (var i = 0u; i < 17u; i++) {
        compacted[dst+i] = boxes[17u*id.x+i];
    }
}
