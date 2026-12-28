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
// A negative duration marks a one-shot. The high bit in count enables
// blending. When unset, only the first 16 bytes are read or uploaded.
struct Clock { elapsed:f32, duration:f32, first:u32, count:u32 }
struct Timing { current:Clock, previous:Clock, weight:vec4f }
@group(0) @binding(6) var<uniform> timing:Timing;

fn play_time(action:Clock, clock:vec2f) -> f32 {
    let phase=clock.x+action.elapsed*clock.y;
    if (action.duration<=0.) {return clamp(phase,0.,-action.duration);}
    return phase-floor(phase/action.duration)*action.duration;
}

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
    return slerp(v,w,t);
}

fn slerp(v:vec4f,w:vec4f,t:f32) -> vec4f {
    let cosine = dot(v,w);
    let q = select(w,-w,cosine<0.);
    if (abs(cosine) > 0.9995) {return normalize(mix(v,q,t));}
    let angle=acos(abs(cosine));
    return normalize(sin((1.-t)*angle)*v+sin(t*angle)*q);
}

fn local(node:Node,time:f32,i:u32,old_time:f32) -> mat4x4f {
    if (node.fixed != 0u) {return node.matrix;}
    var t=channel(node.translation,time,false).xyz;
    var q=channel(node.rotation,time,true);
    var s=channel(node.scale,time,false).xyz;
    if ((timing.current.count & 0x80000000u) != 0u) {
        let prev=nodes[timing.previous.first+i];
        let w=timing.weight.x;
        t=mix(channel(prev.translation,old_time,false).xyz,t,w);
        q=slerp(channel(prev.rotation,old_time,true),q,w);
        s=mix(channel(prev.scale,old_time,false).xyz,s,w);
    }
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
    let time=play_time(timing.current,clock);
    let count=timing.current.count & 0x7fffffffu;
    var old_time=0.;
    if ((timing.current.count & 0x80000000u) != 0u) {
        old_time=play_time(timing.previous,clock);
    }
    let start=actor*count;
    for (var i=0u;i<count;i++) {
        let node=nodes[timing.current.first+i];
        var world=local(node,time,i,old_time);
        if (node.parent!=0xffffffffu) {world=worlds[start+node.parent]*world;}
        worlds[start+i]=world;
    }
    for (var i=0u;i<arrayLength(&joints);i++) {
        let joint=joints[i];
        palettes[actor*arrayLength(&joints)+i]=worlds[start+joint.node]*joint.inverse_bind;
    }
}
