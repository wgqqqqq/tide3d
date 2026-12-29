
// The simulator can run the normal visibility kernels, but cannot consume
// indirect commands. Finish the two compacted ID streams up to the active
// count (not the allocation capacity) before a fixed-size indexed draw.
const HIDDEN_ID = 0xffffffffu;
@compute @workgroup_size(64)
fn mask_tail(@builtin(global_invocation_id) id:vec3u) {
    hide_tail(id.x,vec2u(draws[0].instances, draws[1].instances));
}

// The scan has already published both draw counts. Scatter writes only
// indices < count for each LOD, while the tail writes only indices >= count.
// No cross-workgroup barrier or separate full-size tail dispatch is needed.
@compute @workgroup_size(64)
fn scatter_masked(@builtin(global_invocation_id) id:vec3u, @builtin(local_invocation_index) lane:u32,
                  @builtin(workgroup_id) group:vec3u) {
    scatter_id(id,lane,group);
    hide_tail(id.x,vec2u(draws[0].instances, draws[1].instances));
}

@compute @workgroup_size(64)
fn compact_masked(@builtin(local_invocation_index) lane:u32) {
    compact_block(lane);
    // The final prefix barrier published the two totals to this workgroup.
    // The storage-buffer copy of the counts is not yet synchronized.
    let totals = offsets_by_lane[63];
    for (var i=lane; i<batch.count; i+=64u) {
        hide_tail(i,totals);
    }
}

fn hide_tail(i:u32,totals:vec2u) {
    if (i >= batch.count) { return; }
    if (i >= totals.x) { visible[i] = HIDDEN_ID; }
    if (batch.index_counts.y != 0u && i >= totals.y) {
        visible[batch.capacity + i] = HIDDEN_ID;
    }
}

@vertex
fn from_masked_id(v:Geometry, @location(2) id:u32) -> Surface {
    if (id == HIDDEN_ID) {
        var hidden: Surface;
        hidden.clip = vec4f(0., 0., -1., 1.);
        return hidden;
    }
    return project(v,model_at(id),instances[id].color);
}
