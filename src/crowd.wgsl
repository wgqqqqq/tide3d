// Each lane owns one actor and visits its nodes in parent-first order.
// Scratch and output ranges never overlap another lane's writes.
struct Node {
    matrix: mat4x4f,
    parent: u32,
    fixed: u32,
    translation: vec2u,
    rotation: vec2u,
    scale: vec2u,
}
struct Key { value: array<f32,4>, time:f32 }
struct Joint { inverse_bind:mat4x4f, node:u32 }
@group(0) @binding(0) var<storage,read> nodes:array<Node>;
@group(0) @binding(1) var<storage,read> keys:array<Key>;
@group(0) @binding(2) var<storage,read> joints:array<Joint>;
@group(0) @binding(3) var<storage,read> clocks:array<vec2f>;
@group(0) @binding(4) var<storage,read_write> worlds:array<mat4x4f>;
@group(0) @binding(5) var<storage,read_write> palettes:array<mat4x4f>;
@group(0) @binding(6) var<uniform> timing:vec4f;

fn unpack(k: Key) -> vec4f {
    return vec4f(k.value[0], k.value[1], k.value[2], k.value[3]);
}

// Every track uses its original key times. STEP holds the preceding key.
fn channel(track:vec2u, time:f32, rotation:bool) -> vec4f {
    let end = track.x + (track.y & 0x7fffffffu);
    var lo = track.x;
    var hi = end;
    loop {
        if (lo >= hi) {break;}
        let mid = lo + (hi-lo)/2u;
        if (keys[mid].time <= time) {lo = mid+1u;} else {hi=mid;}
    }
    if (lo == track.x) {return unpack(keys[lo]);}
    let a = keys[lo - 1u];
    let v = unpack(a);
    if (lo == end || (track.y & 0x80000000u) != 0u) {return v;}
    let b = keys[lo];
    let w = unpack(b);
    let t = (time-a.time)/(b.time-a.time);
    if (!rotation) {return mix(v,w,t);}
    let cosine = dot(v,w);
    let q = select(w,-w,cosine<0.);
    if (abs(cosine) > 0.9995) {return normalize(mix(v,q,t));}
    let angle=acos(abs(cosine));
    return normalize(sin((1.-t)*angle)*v+sin(t*angle)*q);
}

fn local(node:Node,time:f32) -> mat4x4f {
    if (node.fixed != 0u) {return node.matrix;}
    let t=channel(node.translation,time,false).xyz;
    let q=channel(node.rotation,time,true);
    let s=channel(node.scale,time,false).xyz;
    let x=q.x; let y=q.y; let z=q.z; let w=q.w;
    return mat4x4f(
        vec4f(vec3f(1.-2.*(y*y+z*z),2.*(x*y+w*z),2.*(x*z-w*y))*s.x,0.),
        vec4f(vec3f(2.*(x*y-w*z),1.-2.*(x*x+z*z),2.*(y*z+w*x))*s.y,0.),
        vec4f(vec3f(2.*(x*z+w*y),2.*(y*z-w*x),1.-2.*(x*x+y*y))*s.z,0.),
        vec4f(t,1.)
    );
}

@compute @workgroup_size(64)
fn animate(@builtin(global_invocation_id) id:vec3u) {
    let actor=id.x;
    if (actor>=arrayLength(&clocks)) {return;}
    let clock=clocks[actor];
    let phase=clock.x+timing.x*clock.y;
    let time=phase-floor(phase/timing.y)*timing.y;
    let start=actor*arrayLength(&nodes);
    for (var i=0u;i<arrayLength(&nodes);i++) {
        let node=nodes[i];
        var world=local(node,time);
        if (node.parent!=0xffffffffu) {world=worlds[start+node.parent]*world;}
        worlds[start+i]=world;
    }
    for (var i=0u;i<arrayLength(&joints);i++) {
        let joint=joints[i];
        palettes[actor*arrayLength(&joints)+i]=worlds[start+joint.node]*joint.inverse_bind;
    }
}
