
// Read the resident 68-byte stream directly. Scalar arrays keep every
// transform column tightly packed even when a record is not 16-byte aligned.
struct Record {
    data: array<f32,16>,
    color: u32,
}
@group(1) @binding(0) var<storage,read> instances: array<Record>;
fn column(i:u32, j:u32) -> vec4f {
    return vec4f(instances[i].data[j], instances[i].data[j+1u],
                 instances[i].data[j+2u],instances[i].data[j+3u]);
}
fn model_at(i:u32) -> mat4x4f {
    return mat4x4f(column(i,0u),column(i,4u),column(i,8u),column(i,12u));
}
@vertex
fn from_id(v:Geometry, @location(2) id:u32) -> Surface {
    return project(v,model_at(id),unpack4x8unorm(instances[id].color).rgb);
}

struct Batch {
    center: vec3f,
    count: u32,
    extent: vec3f,
    capacity: u32,
    index_counts: vec2u,
    padding: vec2u,
}
struct Block {
    masks: vec4u,
    start: vec2u,
}
struct Command {
    indices:u32,
    instances:u32,
    first_index:u32,
    base_vertex:i32,
    first_instance:u32,
}
@group(2) @binding(0) var<uniform> batch: Batch;
@group(2) @binding(1) var<storage,read_write> blocks: array<Block>;
@group(2) @binding(2) var<storage,read_write> visible: array<u32>;
@group(2) @binding(3) var<storage,read_write> draws: array<Command,2>;
var<workgroup> mask_bits:array<atomic<u32>,4>;
var<workgroup> offsets_by_lane:array<vec2u,64>;

fn detail(i:u32) -> u32 {
    // Conservative clip-space box for both meshes. Keep the W extent for
    // perspective clipping, including geometry that crosses the near plane.
    let m = view.clip * model_at(i);
    let p = m * vec4f(batch.center,1.);
    let a = m[0]*batch.extent.x;
    let b = m[1]*batch.extent.y;
    let c = m[2]*batch.extent.z;
    let r = abs(a) + abs(b) + abs(c);
    // Test each clip plane against the three projected half axes. Taking
    // the difference before abs is especially important for the far plane.
    let hi = abs(a.www-a.xyz)+abs(b.www-b.xyz)+abs(c.www-c.xyz);
    let lo = abs(a.ww+a.xy)+abs(b.ww+b.xy)+abs(c.ww+c.xy);
    let w = p.w + max(0.00001,abs(p.w)*0.000001);
    if (any(p.xyz-hi > vec3f(w)) || any(-p.xy-lo > vec2f(w)) || p.z+r.z < -0.00001) {
        return 2u;
    }
    if (batch.index_counts.y == 0u || p.w <= r.w || view.settings.z <= 0.) { return 0u; }
    // Bound the deviation from the projected center in each axis.
    let pixels = view.settings.xy * (r.xy+abs(p.xy/p.w)*r.w)/(p.w-r.w);
    return select(0u,1u,max(pixels.x,pixels.y)<view.settings.z);
}

@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
            @builtin(workgroup_id) group:vec3u) {
    if (id.x < batch.count) {
        let level = detail(id.x);
        if (level < 2u) {
            atomicOr(&mask_bits[level*2u+lane/32u],1u<<(lane%32u));
        }
    }
    workgroupBarrier();
    if (lane == 0u) {
        blocks[group.x].masks = vec4u(atomicLoad(&mask_bits[0]),atomicLoad(&mask_bits[1]),
                                     atomicLoad(&mask_bits[2]),atomicLoad(&mask_bits[3]));
    }
}

// One 64-lane group scans consecutive ranges in parallel. Keep both LOD
// streams stable, even when camera movement changes an arbitrary first block.
@compute @workgroup_size(64)
fn offsets(@builtin(local_invocation_index) lane:u32) {
    let count = (batch.count+63u)/64u;
    let chunk = (count+63u)/64u;
    let begin = chunk*lane;
    let end = min(begin+chunk,count);
    var total = vec2u(0u);
    for (var i=begin; i<end; i++) {
        let bits = countOneBits(blocks[i].masks);
        blocks[i].start = total;
        total += bits.xz + bits.yw;
    }
    offsets_by_lane[lane] = total;
    workgroupBarrier();
    for (var step=1u; step<64u; step*=2u) {
        var add = vec2u(0u);
        if (lane >= step) { add = offsets_by_lane[lane-step]; }
        workgroupBarrier();
        offsets_by_lane[lane] += add;
        workgroupBarrier();
    }
    let prior = offsets_by_lane[lane] - total;
    for (var i=begin; i<end; i++) {
        blocks[i].start += prior;
    }
    if (lane == 63u) {
        let counts = offsets_by_lane[63];
        draws[0] = Command(batch.index_counts.x,counts.x,0u,0,0u);
        draws[1] = Command(batch.index_counts.y,counts.y,0u,0,0u);
    }
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
           @builtin(workgroup_id) group:vec3u) {
    let block = blocks[group.x];
    let word = lane / 32u;
    let bit = 1u << (lane%32u);
    let level = select(1u,0u,(block.masks[word]&bit)!=0u);
    let mask = block.masks[2u*level+word];
    if ((mask&bit)==0u) { return; }
    let rank = countOneBits(mask&(bit-1u)) + select(0u,countOneBits(block.masks[2u*level]),word!=0u);
    visible[level*batch.capacity+block.start[level]+rank] = id.x;
}
