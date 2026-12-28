
// The simulator can run the normal visibility kernels, but cannot consume
// indirect commands. Finish the two compacted ID streams up to the active
// count (not the allocation capacity) before a fixed-size indexed draw.
const HIDDEN_ID = 0xffffffffu;
@compute @workgroup_size(64)
fn mask_tail(@builtin(global_invocation_id) id:vec3u) {
    if (id.x >= batch.count) { return; }
    if (id.x >= draws[0].instances) { visible[id.x] = HIDDEN_ID; }
    if (batch.index_counts.y != 0u && id.x >= draws[1].instances) {
        visible[batch.capacity + id.x] = HIDDEN_ID;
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
