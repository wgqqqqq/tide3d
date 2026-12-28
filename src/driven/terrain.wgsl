
// One coarse 6x6 root, with an optional 6x6 array of finer 4x4 meshlets.
// Page slots are 25 x 25 vertices even for the short coarse payload.
struct Tile {
    center: vec3f, coarse: u32,
    extent: vec3f, fine: u32,
    threshold: f32, padding: u32, pad2: vec2u,
}
struct TerrainDraw {
    indices:atomic<u32>, instances:u32, first:u32, base:i32, origin:u32,
    roots:atomic<u32>, refined:atomic<u32>, leaves:atomic<u32>,
}
@group(1) @binding(1) var<storage,read> tiles:array<Tile>;
@group(1) @binding(2) var<storage,read_write> ground_draw:TerrainDraw;
@group(1) @binding(6) var<storage,read> patches:array<u32>;
@group(1) @binding(7) var<storage,read_write> ground_indices:array<u32>;
var<workgroup> root_lod:u32;

@compute @workgroup_size(64)
fn select_terrain(@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32){
    let tile=tiles[group.x];
    let identity=mat4x4f(vec4f(1.,0.,0.,0.),vec4f(0.,1.,0.,0.),vec4f(0.,0.,1.,0.),vec4f(0.,0.,0.,1.));
    if (lane==0u) {
        root_lod=choose_detail(identity,tile.center,tile.extent,tile.threshold);
        if (root_lod==0u && tile.fine==0xffffffffu) {root_lod=1u;}
    }
    workgroupBarrier();
    if (root_lod==2u) {return;}
    if (lane==0u) {atomicAdd(&ground_draw.roots,1u);}
    if (root_lod==1u) {
        if (lane==0u) {
            let write_at=atomicAdd(&ground_draw.indices,216u);
            for(var i=0u;i<216u;i++){ground_indices[write_at+i]=tile.coarse+patches[i];}
        }
        return;
    }
    if (lane==0u) {atomicAdd(&ground_draw.refined,1u);}
    if (lane>=36u) {return;}
    let ix=vec2f(f32(lane%6u),f32(lane/6u));
    let span=tile.extent.xz/6.;
    let center=tile.center+vec3f((ix.x*2.-5.)*span.x,0.,(ix.y*2.-5.)*span.y);
    let half_box=vec3f(span.x,tile.extent.y,span.y);
    if (choose_detail(identity,center,half_box,0.)==2u){return;}
    atomicAdd(&ground_draw.leaves,1u);
    let write_at=atomicAdd(&ground_draw.indices,96u);
    for (var i=0u;i<96u;i++){
        ground_indices[write_at+i]=tile.fine+patches[216u+lane*96u+i];
    }
}

@vertex
fn terrain_vertex(v:Geometry,@builtin(vertex_index) index:u32)->Surface {
    let id=index/625u;
    return project(v,model_at(id),instances[id].color);
}
