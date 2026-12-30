// Straight-line surface expressions emitted by node-program.js. Each result
// owns one register. The view decoder checks backward references and bounds.
// Evaluate the same program in the lit pass and the alpha-tested shadow pass.
struct NodeSurface {
    base: vec4f,
    rough: f32,
    metal: f32,
}

fn node_surface(info:u32, world:vec3f, normal:vec3f, uv:vec2f, base:vec4f, rough:f32, metal:f32, shadow:bool) -> NodeSurface {
    var result = NodeSurface(base,rough,metal);
    let st = data_uv(uv,maps.rough);
    let dx = dpdx(st);
    let dy = dpdy(st);
    if ((info&3u)!=0u || info>>24u==0u) { return result; }
    var regs:array<vec4f,48>;
    var row = (info>>16u)&255u;
    for(var pc=0u;pc<(info>>24u);pc++) {
        let cmd = vec4u(view.node_program[row]);
        row++;
        let a = regs[cmd.y];
        let b = regs[min(cmd.z,47u)];
        let c = regs[cmd.w];
        var r = vec4f(0.);
        switch cmd.x {
            case 0u: { r=view.node_program[row]; row++; }
            case 1u: { r=vec4f(uv,0.,1.); }
            case 2u: { r=vec4f(world,1.); }
            case 3u: { r=vec4f(normal,1.); }
            case 4u: { r=view.eye; }
            case 5u: { r=base; }
            case 6u: { r=textureSampleGrad(rough_map,rough_sampler,st,dx,dy); }
            case 7u: {
                let i=cmd.z;
                r=vec4f(a[i&3u],a[(i>>2u)&3u],a[(i>>4u)&3u],a[i>>6u]);
            }
            case 8u: { r=vec4f(a.x,b.x,c.x,1.); }
            case 9u: { r=a+b; }
            case 10u: { r=a-b; }
            case 11u: { r=a*b; }
            case 12u: { r=a/b; }
            case 13u: { r=min(a,b); }
            case 14u: { r=max(a,b); }
            case 15u: { r=pow(a,b); }
            case 16u: { r=step(a,b); }
            case 17u: { r=a-b*floor(a/b); }
            case 18u: { r=sin(a); }
            case 19u: { r=cos(a); }
            case 20u: { r=abs(a); }
            case 21u: { r=1.-a; }
            case 22u: { r=-a; }
            case 23u: { r=fract(a); }
            case 24u: { r=floor(a); }
            case 25u: { r=ceil(a); }
            case 26u: { r=sqrt(a); }
            case 27u: { r=vec4f(normalize(a.xyz),1.); }
            case 28u: { r=vec4f(normalize(a.xy),0.,1.); }
            case 29u: { r=0.5-0.5*cos(a*6.2831853); }
            case 30u: { r=vec4f(dot(a.xyz,b.xyz)); }
            case 31u: { r=vec4f(dot(a.xy,b.xy)); }
            case 32u: { r=mix(a,b,c); }
            case 33u: { r=clamp(a,b,c); }
            case 34u: { r=smoothstep(a,b,c); }
            case 40u: { result.base=vec4f(a.xyz,select(1.,a.w,cmd.z==4u)); }
            // r188 uses colorNode.a in the depth material. opacityNode
            // belongs to the camera pass only.
            case 41u: { if (!shadow) { result.base.a*=a.x; } }
            case 42u: { result.rough=saturate(a.x); }
            case 43u: { result.metal=saturate(a.x); }
            default: {}
        }
        regs[pc]=r;
    }
    return result;
}
