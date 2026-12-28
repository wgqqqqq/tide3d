// Repack the indices of each visible cluster into one indirect triangle list.
// Only opaque, order-independent draws may be merged this way.
struct Cluster {
    lo: vec3f, first: u32,
    hi: vec3f, count: u32,
}
struct Draw {
    indices: atomic<u32>, instances: u32, first_index: u32,
    base_vertex: i32, first_instance: u32,
}
@group(0) @binding(0) var<uniform> planes: array<vec4f,6>;
@group(0) @binding(1) var<storage,read> clusters: array<Cluster>;
@group(0) @binding(2) var<storage,read> source: array<u32>;
@group(0) @binding(3) var<storage,read_write> compact: array<u32>;
@group(0) @binding(4) var<storage,read_write> draw: Draw;

fn visible(c: Cluster) -> bool {
    for (var i=0u; i<6u; i++) {
        let p = planes[i];
        let a = p.xyz * select(c.lo,c.hi,p.xyz >= vec3f(0.));
        let tolerance = 1e-6 * (abs(a.x)+abs(a.y)+abs(a.z)+abs(p.w)+1.);
        if (a.x+a.y+a.z+p.w < -tolerance) { return false; }
    }
    return true;
}

var<workgroup> start: u32;
@compute @workgroup_size(64)
fn cull(@builtin(workgroup_id) group:vec3u, @builtin(num_workgroups) grid:vec3u,
        @builtin(local_invocation_index) lane:u32) {
    let i = group.y*grid.x + group.x;
    if (lane == 0u) {
        start = 0xffffffffu;
        if (i < arrayLength(&clusters) && visible(clusters[i])) {
            start = atomicAdd(&draw.indices,clusters[i].count);
        }
    }
    workgroupBarrier();
    if (start == 0xffffffffu) { return; }
    for (var j=lane; j<clusters[i].count; j+=64u) {
        compact[start+j] = source[clusters[i].first+j];
    }
}
