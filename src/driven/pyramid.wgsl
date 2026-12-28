// Standard depth, 1.0 is clear. Every texel stores the FARTHEST sample.
// A single hole anywhere in a tile prevents that tile from hiding a box.
@group(0) @binding(0) var depth: texture_depth_multisampled_2d;
@group(0) @binding(1) var previous: texture_2d<f32>;
@group(0) @binding(2) var output_level: texture_storage_2d<r32float,write>;

@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) id:vec3u) {
    if (any(id.xy >= textureDimensions(output_level))) { return; }
    let end = min(id.xy*2u + 2u, textureDimensions(depth));
    var farthest = 0.;
    for (var y=id.y*2u; y<end.y; y++) {
        for (var x=id.x*2u; x<end.x; x++) {
            for (var sample=0; sample<4; sample++) {
                farthest = max(farthest,textureLoad(depth,vec2u(x,y),sample));
            }
        }
    }
    textureStore(output_level,id.xy,vec4f(farthest));
}

// For odd input dimensions fold the unmatched row/column into the last
// parent. Lookup uses a clamped right shift to cover the same footprint.
@compute @workgroup_size(8,8)
fn reduce(@builtin(global_invocation_id) id:vec3u) {
    let dst = textureDimensions(output_level);
    if (any(id.xy >= dst)) { return; }
    let end = select(id.xy*2u + 2u, textureDimensions(previous), id.xy+1u==dst);
    var farthest = 0.;
    for (var y=id.y*2u; y<end.y; y++) {
        for (var x=id.x*2u; x<end.x; x++) {
            farthest = max(farthest,textureLoad(previous,vec2u(x,y),0).r);
        }
    }
    textureStore(output_level,id.xy,vec4f(farthest));
}
