struct Camera { clip:mat4x4f, joints:u32, srgb:u32, root:mat4x4f, fog:vec4f, fog_end:vec4f }
@group(0) @binding(0) var<storage,read> palettes:array<mat4x4f>;
@group(0) @binding(1) var<uniform> camera:Camera;

struct Out { @builtin(position) clip:vec4f, @location(0) rgb:vec3f }

@vertex
fn deform(@builtin(instance_index) actor:u32,
    @location(0) p:vec3f, @location(1) n:vec3f,
    @location(2) j:vec4u, @location(3) w:vec4f, @location(4) base:vec4f,
    @location(5) a:vec4f, @location(6) b:vec4f, @location(7) c:vec4f,
    @location(8) d:vec4f, @location(9) tint:vec4f) -> Out {
    let i = actor*camera.joints;
    let skin=palettes[i+j.x]*w.x+palettes[i+j.y]*w.y+
             palettes[i+j.z]*w.z+palettes[i+j.w]*w.w;
    let m=camera.root*(mat4x4f(a,b,c,d)*skin);
    let x=m[0].xyz;
    let y=m[1].xyz;
    let z=m[2].xyz;
    let yz=cross(y,z);
    let normal=normalize((yz*n.x+cross(z,x)*n.y+cross(x,y)*n.z)*sign(dot(x,yz)));
    let light=0.32+0.68*max(0.,dot(normal,normalize(vec3f(-0.45,0.8,0.65))));
    let linear=select(pow((tint.rgb+0.055)/1.055,vec3f(2.4)),tint.rgb/12.92,tint.rgb<=vec3f(0.04045));
    return Out(camera.clip*m*vec4f(p,1.),light*base.rgb*linear);
}

@fragment fn color(input:Out)->@location(0) vec4f {
    var c = max(input.rgb,vec3f(0.));
    if (camera.fog_end.x>0.) {
        c=mix(c,camera.fog.xyz,smoothstep(camera.fog.w,camera.fog_end.x,1./input.clip.w));
    }
    if (camera.srgb != 0u) { return vec4f(c,1.); }
    return vec4f(select(1.055*pow(c,vec3f(1./2.4))-0.055,12.92*c,c<=vec3f(0.0031308)),1.);
}
