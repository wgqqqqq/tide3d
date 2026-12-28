// Copy the clock and its 68-byte placement into the same slot. The shared
// pose and draw pipelines consume this compact prefix without CPU readback.
struct Actor {
    matrix: array<f32, 16>,
    tint: u32,
}
struct Camera {
    clip: mat4x4f, joints: u32, srgb: u32, radius: f32, root: mat4x4f,
}
struct Commands {
    indices: u32, instances: u32, first: u32, base: i32, start: u32,
    workgroups: u32, y: u32, z: u32,
}
@group(0) @binding(0) var<storage, read> actors: array<Actor>;
@group(0) @binding(1) var<storage, read> clocks: array<vec2f>;
@group(0) @binding(2) var<uniform> view: Camera;
@group(0) @binding(3) var<storage, read_write> selected: array<Actor>;
@group(0) @binding(4) var<storage, read_write> phases: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> commands: Commands;

fn column(i:u32, j:u32) -> vec4f {
    return vec4f(actors[i].matrix[j], actors[i].matrix[j + 1u],
                 actors[i].matrix[j + 2u], actors[i].matrix[j + 3u]);
}

// The plane coefficients are local, so shear and nonuniform scale are safe.
fn outside(plane:vec4f) -> bool {
    let margin = max(0.00001, abs(plane.w) * 0.000001);
    return plane.w + view.radius * length(plane.xyz) < -margin;
}

struct Block { mask:vec2u, start:u32, pad:u32 }
@group(0) @binding(6) var<storage,read_write> blocks:array<Block>;
override explicit_mask_clear:bool = false;
var<workgroup> mask:array<atomic<u32>,2>;

@compute @workgroup_size(64)
fn select_actors(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32) {
    if (explicit_mask_clear) {
        if (lane < 2u) { atomicStore(&mask[lane],0u); }
        workgroupBarrier();
    }
    let i = id.x;
    if (i < arrayLength(&actors)) {
        let model = mat4x4f(column(i,0u),column(i,4u),column(i,8u),column(i,12u));
        let m = transpose(view.clip * (view.root * model));
        if (!(outside(m[3]+m[0]) || outside(m[3]-m[0]) ||
            outside(m[3]+m[1]) || outside(m[3]-m[1]) ||
            outside(m[2]) || outside(m[3]-m[2]))) {
            atomicOr(&mask[lane / 32u],1u << (lane % 32u));
        }
    }
    workgroupBarrier();
    if (lane==0u) {
        blocks[i/64u].mask = vec2u(atomicLoad(&mask[0]),atomicLoad(&mask[1]));
    }
}

// Scan one entry per 64 actors, not one entry per actor. Preserve the
// original submission order across cameras even for coincident geometry.
@compute @workgroup_size(1)
fn offsets() {
    var total=0u;
    for (var i=0u;i<arrayLength(&blocks);i++) {
        blocks[i].start=total;
        let counts=countOneBits(blocks[i].mask);
        total+=counts.x+counts.y;
    }
    commands.instances=total;
    commands.workgroups=(total+63u)/64u;
}

@compute @workgroup_size(64)
fn gather(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32) {
    let i=id.x;
    let block=blocks[i/64u];
    let word=block.mask[lane/32u];
    let bit=1u << (lane % 32u);
    if ((word & bit)==0u) { return; }
    let prior=select(0u,countOneBits(block.mask.x),lane>=32u);
    let slot=block.start+prior+countOneBits(word & (bit-1u));
    selected[slot] = actors[i];
    phases[slot] = clocks[i];
}
