
// Separate entry point keeps the baseline grouped shader free of depth bindings.
@group(2) @binding(6) var pyramid: texture_2d<f32>;

fn hidden(row:Single) -> bool {
    // Linear-fractional projection has its extrema at box corners for w>0.
    // Never use a projected rectangle crossing the eye or the near plane.
    var lo = vec3f(1.);
    var hi = vec2f(-1.);
    for (var i=0u; i<8u; i++) {
        let sign = select(vec3f(-1.),vec3f(1.),(vec3u(i) & vec3u(1,2,4)) != vec3u(0));
        let p = view.clip * (row.model * vec4f(row.center+sign*row.extent,1.));
        if (!(p.w > 0.00001 && p.z > 0.)) { return false; }
        let ndc = vec3f(p.x,-p.y,p.z)/p.w;
        lo = min(lo,ndc);
        hi = max(hi,ndc.xy);
    }
    let size = view.settings.xy;
    let first = vec2u(clamp(floor((lo.xy*0.5+0.5)*size)-1.,vec2f(0.),size-1.));
    let last = vec2u(clamp(ceil((hi*0.5+0.5)*size)+1.,vec2f(0.),size-1.));
    if (any(last < first)) { return false; }
    // Aim for 4..8 texels on the longest axis, testing every covered tile.
    let span = last-first+1u;
    let level = min(textureNumLevels(pyramid)-1u,
                    max(firstLeadingBit(max(span.x,span.y)),3u)-3u);
    let limit = textureDimensions(pyramid,level)-1u;
    let a = min(first >> vec2u(level+1u),limit);
    let b = min(last >> vec2u(level+1u),limit);
    let nearest = lo.z-0.00001;
    for (var y=a.y; y<=b.y; y++) {
        for (var x=a.x; x<=b.x; x++) {
            if (!(nearest > textureLoad(pyramid,vec2u(x,y),level).r)) { return false; }
        }
    }
    return true;
}

@compute @workgroup_size(64)
fn grouped_hiz(@builtin(global_invocation_id) id:vec3u) {
    if (id.x >= singles[0].count) { return; }
    let row = singles[id.x];
    let shown = detail(row.model,row.center,row.extent,false) == 0u && !hidden(row);
    commands[id.x] = Command(row.indices,select(0u,1u,shown),0u,0,0u);
}
