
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
    return project(v,model_at(id),instances[id].color);
}

struct Batch {
    center: vec3f,
    count: u32,
    extent: vec3f,
    capacity: u32,
    index_counts: vec2u,
    padding: vec2u,
}
// Each segment holds up to 16,384 instances. The first block uses the
// previous eight padding bytes for its segment total, then the prefix.
const BLOCKS_PER_SEGMENT = 256u;
struct Block {
    masks: vec4u,
    start: vec2u,
    segment: vec2u,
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
override explicit_mask_clear:bool = false;
var<workgroup> mask_bits:array<atomic<u32>,4>;
var<workgroup> offsets_by_lane:array<vec2u,64>;

fn detail(model:mat4x4f, center:vec3f, extent:vec3f, has_lod:bool) -> u32 {
    return choose_detail(model,center,extent,select(0.,view.settings.z,has_lod));
}
fn choose_detail(model:mat4x4f, center:vec3f, extent:vec3f, threshold:f32) -> u32 {
    // Conservative clip-space box for both meshes. Keep the W extent for
    // perspective clipping, including geometry that crosses the near plane.
    let m = view.clip * model;
    let p = m * vec4f(center,1.);
    let a = m[0]*extent.x;
    let b = m[1]*extent.y;
    let c = m[2]*extent.z;
    let r = abs(a) + abs(b) + abs(c);
    // Test each clip plane against the three projected half axes. Taking
    // the difference before abs is especially important for the far plane.
    let hi = abs(a.www-a.xyz)+abs(b.www-b.xyz)+abs(c.www-c.xyz);
    let lo = abs(a.ww+a.xy)+abs(b.ww+b.xy)+abs(c.ww+c.xy);
    let w = p.w + max(0.00001,abs(p.w)*0.000001);
    if (any(p.xyz-hi > vec3f(w)) || any(-p.xy-lo > vec2f(w)) || p.z+r.z < -0.00001) {
        return 2u;
    }
    if (p.w <= r.w || threshold <= 0.) { return 0u; }
    // Bound the deviation from the projected center in each axis.
    let pixels = view.settings.xy * (r.xy+abs(p.xy/p.w)*r.w)/(p.w-r.w);
    return select(0u,1u,max(pixels.x,pixels.y)<threshold);
}

// One lane per single-instance mesh. Each command references local instance
// zero, so no compaction or nonzero first-instance feature is needed.
struct Single {
    model: mat4x4f,
    center: vec3f,
    indices: u32,
    extent: vec3f,
    count: u32,
}
@group(1) @binding(1) var<storage,read> singles: array<Single>;
@group(1) @binding(2) var<storage,read_write> commands: array<Command>;

@compute @workgroup_size(64)
fn grouped(@builtin(global_invocation_id) id:vec3u) {
    if (id.x >= singles[0].count) { return; }
    let row = singles[id.x];
    let shown = detail(row.model,row.center,row.extent,false) == 0u;
    commands[id.x] = Command(row.indices,select(0u,1u,shown),0u,0,0u);
}

// Planar expansion guarantees these four lanes determine the full matrix.
// Reconstruct from the final record so this also works after partial updates.
// Do not read the upload buffer, which may contain only this frame's edits.
fn upright_at(i:u32) -> mat4x4f {
    let a = instances[i].data[0];
    let b = instances[i].data[2];
    return mat4x4f(vec4f(a,0.,b,0.), vec4f(0.,1.,0.,0.), vec4f(-b,0.,a,0.),
                  vec4f(instances[i].data[12],0.,instances[i].data[14],1.));
}

@compute @workgroup_size(64)
fn classify_planar(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
                   @builtin(workgroup_id) group:vec3u) {
    classify_block(id,lane,group,true);
}

@compute @workgroup_size(64)
fn classify(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
            @builtin(workgroup_id) group:vec3u) {
    classify_block(id,lane,group,false);
}

fn classify_block(id:vec3u,lane:u32,group:vec3u,planar:bool) {
    if (explicit_mask_clear) {
        if (lane < 4u) { atomicStore(&mask_bits[lane],0u); }
        workgroupBarrier();
    }
    if (id.x < batch.count) {
        var model: mat4x4f;
        if (planar) { model = upright_at(id.x); }
        else { model = model_at(id.x); }
        let level = detail(model,batch.center,batch.extent,batch.index_counts.y != 0u);
        if (level < 2u) {
            atomicOr(&mask_bits[level*2u+lane/32u],1u<<(lane%32u));
        }
    }
    workgroupBarrier();
    if (lane == 0u) {
        blocks[group.x].masks = vec4u(atomicLoad(&mask_bits[0]),atomicLoad(&mask_bits[1]),
                                     atomicLoad(&mask_bits[2]),atomicLoad(&mask_bits[3]));
        // Single-workgroup scans write absolute offsets. Clear any segment
        // bases left by a previous frame, including after a mode change.
        if (group.x % BLOCKS_PER_SEGMENT == 0u) {
            blocks[group.x].segment = vec2u(0u);
        }
    }
}

// Exclusive prefix in both streams. Lane 63 retains the inclusive total.
// All lanes must participate, including any beyond the workgroup's tail.
fn prefix(lane:u32, total:vec2u) -> vec2u {
    offsets_by_lane[lane] = total;
    workgroupBarrier();
    for (var step=1u; step<64u; step*=2u) {
        var add = vec2u(0u);
        if (lane >= step) { add = offsets_by_lane[lane-step]; }
        workgroupBarrier();
        offsets_by_lane[lane] += add;
        workgroupBarrier();
    }
    return offsets_by_lane[lane] - total;
}

fn finish_counts() {
    let counts = offsets_by_lane[63];
    draws[0] = Command(batch.index_counts.x,counts.x,0u,0,0u);
    draws[1] = Command(batch.index_counts.y,counts.y,0u,0,0u);
}

// One workgroup for short batches. Each lane classifies a consecutive
// range, so its exclusive prefix and the set bits in ascending order
// reproduce the multi-dispatch output without touching the block buffer.
@compute @workgroup_size(64)
fn compact(@builtin(local_invocation_index) lane:u32) {
    compact_block(lane);
}

fn compact_block(lane:u32) {
    let chunk = (batch.count+63u)/64u;
    let begin = lane*chunk;
    let end = min(begin+chunk,batch.count);
    var masks = vec2u(0u);
    for (var i=begin; i<end; i++) {
        let level = detail(model_at(i),batch.center,batch.extent,batch.index_counts.y!=0u);
        let bit = 1u << (i-begin);
        masks.x |= select(0u,bit,level==0u);
        masks.y |= select(0u,bit,level==1u);
    }
    // All lanes participate, including empty lanes at the end of a batch.
    var next = prefix(lane,countOneBits(masks)) + vec2u(0u,batch.capacity);
    if (lane == 63u) { finish_counts(); }
    while (masks.x != 0u) {
        visible[next.x] = begin + firstTrailingBit(masks.x);
        masks.x &= masks.x - 1u;
        next.x += 1u;
    }
    while (masks.y != 0u) {
        visible[next.y] = begin + firstTrailingBit(masks.y);
        masks.y &= masks.y - 1u;
        next.y += 1u;
    }
}

// A single dispatch handles both the original small-batch scan and the
// segmented path. Order follows consecutive lanes, never atomic scheduling.
@compute @workgroup_size(64)
fn offsets(@builtin(local_invocation_index) lane:u32,
           @builtin(workgroup_id) group:vec3u,
           @builtin(num_workgroups) grid:vec3u) {
    let blocks_in_batch = (batch.count+63u)/64u;
    let first = group.x*BLOCKS_PER_SEGMENT;
    let last = select(blocks_in_batch,min(first+BLOCKS_PER_SEGMENT,blocks_in_batch),grid.x>1u);
    let chunk = (last-first+63u)/64u;
    let begin = first+chunk*lane;
    let end = min(begin+chunk,last);
    var total = vec2u(0u);
    for (var i=begin; i<end; i++) {
        let bits = countOneBits(blocks[i].masks);
        blocks[i].start = total;
        total += bits.xz + bits.yw;
    }
    let prior = prefix(lane,total);
    for (var i=begin; i<end; i++) {
        blocks[i].start += prior;
    }
    if (lane == 63u) {
        if (grid.x > 1u) {
            blocks[first].segment = offsets_by_lane[63];
        } else {
            finish_counts();
        }
    }
}

// A million instances reduce to 62 summary pairs. Replace them in place
// with exclusive prefixes. Scatter folds the base into its final index,
// avoiding a separate pass over all blocks to propagate segment offsets.
@compute @workgroup_size(64)
fn segment_offsets(@builtin(local_invocation_index) lane:u32) {
    let count = ((batch.count+63u)/64u+BLOCKS_PER_SEGMENT-1u)/BLOCKS_PER_SEGMENT;
    let chunk = (count+63u)/64u;
    let begin = chunk*lane;
    let end = min(begin+chunk,count);
    var total = vec2u(0u);
    for (var i=begin; i<end; i++) {
        let index = i*BLOCKS_PER_SEGMENT;
        let counts = blocks[index].segment;
        blocks[index].segment = total;
        total += counts;
    }
    let prior = prefix(lane,total);
    for (var i=begin; i<end; i++) {
        blocks[i*BLOCKS_PER_SEGMENT].segment += prior;
    }
    if (lane == 63u) { finish_counts(); }
}

@compute @workgroup_size(64)
fn scatter(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
           @builtin(workgroup_id) group:vec3u) {
    scatter_id(id,lane,group);
}

fn scatter_id(id:vec3u,lane:u32,group:vec3u) {
    let block = blocks[group.x];
    let word = lane / 32u;
    let bit = 1u << (lane%32u);
    let level = select(1u,0u,(block.masks[word]&bit)!=0u);
    let mask = block.masks[2u*level+word];
    if ((mask&bit)==0u) { return; }
    let rank = countOneBits(mask&(bit-1u)) + select(0u,countOneBits(block.masks[2u*level]),word!=0u);
    let first = (group.x/BLOCKS_PER_SEGMENT)*BLOCKS_PER_SEGMENT;
    let base = blocks[first].segment[level] + block.start[level];
    visible[level*batch.capacity+base+rank] = id.x;
}
