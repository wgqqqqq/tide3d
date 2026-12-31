// Straight-line surface expressions emitted by node-program.js. Each result
// owns one register. The view decoder checks backward references and bounds.
// Evaluate the same program in the lit pass and the alpha-tested shadow pass.
struct NodeSurface {
    base: vec4f,
    rough: f32,
    metal: f32,
    visible: bool,
    shadow_position: vec3f,
    position: vec3f,
    world_normal: vec3f,
    emission: vec3f,
    direct_gain: vec3f,
    indirect_gain: vec3f,
    planar: f32,
}

// 3D MaterialX gradient noise. Lattice, gradient selection and scale follow
// the r188 MaterialXNoise.js implementation (three.js, MIT, see
// tools/compare/THREE-LICENSE.txt). Use one lattice key per corner and
// three of its bytes for the independent RGB gradients.
fn mx_rot(v:u32,n:u32)->u32 {
    return (v<<n)|(v>>(32u-n));
}

fn mx_corner(cell:vec3i, delta:vec3f)->vec3f {
    var a=0xdeadbf08u+u32(cell.x);
    var b=0xdeadbf08u+u32(cell.y);
    var c=0xdeadbf08u+u32(cell.z);
    c=(c^b)-mx_rot(b,14u);
    a=(a^c)-mx_rot(c,11u);
    b=(b^a)-mx_rot(a,25u);
    c=(c^b)-mx_rot(b,16u);
    a=(a^c)-mx_rot(c,4u);
    b=(b^a)-mx_rot(a,14u);
    c=(c^b)-mx_rot(b,24u);
    let h=vec3u(c,c>>8u,c>>16u)&vec3u(15u);
    let u=select(delta.yyy,delta.xxx,h<vec3u(8u));
    let q=select(delta.zzz,delta.xxx,(h==vec3u(12u))|(h==vec3u(14u)));
    let v=select(q,delta.yyy,h<vec3u(4u));
    return select(u,-u,(h&vec3u(1u))!=vec3u(0u))+
           select(v,-v,(h&vec3u(2u))!=vec3u(0u));
}

fn mx_perlin(p:vec3f)->vec3f {
    let origin=vec3i(floor(p));
    let t=fract(p);
    let blend=t*t*t*(t*(t*6.-15.)+10.);
    var value=vec3f(0.);
    for(var k=0u;k<8u;k++){
        let offset=vec3i(i32(k&1u),i32((k>>1u)&1u),i32(k>>2u));
        let w=select(1.-blend,blend,offset!=vec3i(0));
        value+=w.x*w.y*w.z*mx_corner(origin+offset,t-vec3f(offset));
    }
    return .982*value;
}

fn mx_fractal(point:vec3f,settings:vec3f)->vec3f {
    var p=point;
    var gain=1.;
    var sum=vec3f(0.);
    let levels=min(8u,u32(settings.x));
    for(var i=0u;i<levels;i++){
        sum+=gain*mx_perlin(p);
        p*=settings.y;
        gain*=settings.z;
    }
    return sum;
}

// Derivatives must be captured before divergent alpha or mask discard.
// The output program can then reuse both native UV0 samples.
struct NodeInputs {
    local: vec3f,
    world: vec3f,
    normal: vec3f,
    uv: vec2f,
    base: vec4f,
    rough_texel: vec4f,
    front: bool,
}

fn node_inputs(local:vec3f,world:vec3f,normal:vec3f,uv:vec2f,base:vec4f,front:bool) -> NodeInputs {
    let st = data_uv(uv,maps.rough);
    return NodeInputs(local,world,normal,uv,base,textureSampleGrad(rough_map,rough_sampler,st,dpdx(st),dpdy(st)),front);
}

fn node_surface(info:u32, input:NodeInputs, rough:f32, metal:f32, shadow:bool, after_light:bool, lit:vec4f, vertex_stage:bool) -> NodeSurface {
    var result = NodeSurface(input.base,rough,metal,true,input.world,input.local,vec3f(0.),vec3f(0.),vec3f(1.),vec3f(1.),0.);
    var count = (info>>24u)&127u;
    if ((info&3u)!=0u || (!after_light && count==0u)) { return result; }
    var row = (info>>16u)&127u;
    if ((info>>31u)!=0u) {
        let stages = vec2u(view.node_program[row].xy);
        row += select(1u,stages.x,after_light);
        count = select(count,stages.y,after_light);
    }
    var regs:array<vec4f,48>;
    for(var pc=0u;pc<count;pc++) {
        let cmd = vec4u(view.node_program[row]);
        row++;
        let a = regs[cmd.y];
        let b = regs[min(cmd.z,47u)];
        let c = regs[cmd.w];
        var r = vec4f(0.);
        switch cmd.x {
            case 0u: { r=view.node_program[row]; row++; }
            case 1u: { r=vec4f(input.uv,0.,1.); }
            case 2u: { r=vec4f(input.world,1.); }
            case 3u: { r=vec4f(input.normal,1.); }
            case 4u: { r=view.eye; }
            case 5u: { r=input.base; }
            case 6u: { r=input.rough_texel; }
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
            case 35u: { r=vec4f(input.local,1.); }
            case 36u: { r=select(vec4f(0.),vec4f(1.),a<b); }
            case 37u: { r=select(vec4f(0.),vec4f(1.),a>b); }
            case 38u,39u: {
                let value=mx_fractal(a.xyz,b.xyz);
                r=select(vec4f(value,1.),vec4f(value.x),cmd.x==38u);
            }
            case 40u: { result.base=vec4f(a.xyz,select(1.,a.w,cmd.z==4u)); }
            // r188 uses colorNode.a in the depth material. opacityNode
            // belongs to the camera pass only.
            case 41u: { if (!shadow) { result.base.a*=a.x; } }
            case 42u: { result.rough=saturate(a.x); }
            case 43u: { result.metal=saturate(a.x); }
            case 44u: { result.visible=a.x!=0.; }
            // A dedicated shadow mask replaces the visible mask only in depth.
            case 45u: { if(shadow){result.visible=a.x!=0.;} }
            // WebGLNodesHandler uses a separate WebGL depth material.
            case 46u: { if(!shadow){result.visible=a.x!=0.;} }
            case 47u: { result.shadow_position=a.xyz; }
            case 48u: { r=lit; }
            case 49u: { result.base=vec4f(a.xyz,select(1.,a.w,cmd.z==4u)); }
            case 50u: { r=vec4f(select(0.,1.,input.front)); }
            case 51u: { r=atan2(a,b); }
            case 52u: { r=atan(a); }
            case 53u: { r=select(c,b,a.x!=0.); }
            case 54u: { r=select(vec4f(0.),vec4f(1.),a==vec4f(0.)); }
            case 55u: { r=select(vec4f(0.),vec4f(1.),(a!=vec4f(0.))&(b!=vec4f(0.))); }
            case 56u: { r=select(vec4f(0.),vec4f(1.),(a!=vec4f(0.))|(b!=vec4f(0.))); }
            case 57u: {
                let luma=dot(a.rgb,vec3f(.2126,.7152,.0722));
                r=vec4f(max(vec3f(0.),mix(vec3f(luma),a.rgb,b.x)),1.);
            }
            case 58u: { r=select(vec4f(0.),vec4f(1.),a==b); }
            case 59u: { r=select(vec4f(0.),vec4f(1.),a!=b); }
            case 60u: { r=select(vec4f(0.),vec4f(1.),a<=b); }
            case 61u: { r=select(vec4f(0.),vec4f(1.),a>=b); }
            case 62u,63u: {
                // Never reduce padding lanes, e.g. the implicit w=1 of a vec3.
                let lanes=vec4u(0,1,2,3)<vec4u(cmd.z);
                let test=a!=vec4f(0.);
                let ok=select(all(test|(!lanes)),any(test&lanes),cmd.x==63u);
                r=vec4f(select(0.,1.,ok));
            }
            case 69u: { if(vertex_stage){result.position=a.xyz;return result;} }
            case 65u: { result.world_normal=a.xyz; }
            case 66u: { result.emission=max(a.xyz,vec3f(0.)); }
            case 67u: { result.direct_gain=max(a.xyz,vec3f(0.)); }
            case 70u: { result.planar=clamp(a.x,0.,1.); }
            case 68u: { result.indirect_gain=max(a.xyz,vec3f(0.)); }
            case 64u: { r=select(c,b,a!=vec4f(0.)); }
            default: {}
        }
        regs[pc]=r;
    }
    return result;
}
