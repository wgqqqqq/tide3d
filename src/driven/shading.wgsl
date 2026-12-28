struct View {
    clip: mat4x4f,
    eye: vec4f,
    settings: vec4f,
}
@group(0) @binding(0) var<uniform> view: View;
struct Geometry {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
}
// Match raster coverage across the attribute and storage vertex paths.
// A solid instance color must not depend on barycentric interpolation.
struct Surface {
    @invariant @builtin(position) clip: vec4f,
    @location(0) world: vec3f,
    @location(1) normal: vec3f,
    @interpolate(flat) @location(2) color: vec3f,
}
fn project(v: Geometry, model: mat4x4f, color: vec3f) -> Surface {
    let world = model * vec4f(v.position, 1.);
    let x = model[0].xyz;
    let y = model[1].xyz;
    let z = model[2].xyz;
    let yz = cross(y,z);
    let cofactor = mat3x3f(yz, cross(z,x), cross(x,y));
    let n = cofactor * v.normal * select(-1.,1.,dot(x,yz) >= 0.);
    return Surface(view.clip * world, world.xyz, n, color);
}
@vertex
fn direct(v: Geometry, @location(2) x:vec4f, @location(3) y:vec4f,
          @location(4) z:vec4f, @location(5) t:vec4f, @location(6) color:u32) -> Surface {
    return project(v,mat4x4f(x,y,z,t),unpack4x8unorm(color).rgb);
}

fn linear(s:vec3f) -> vec3f {
    return select(pow((s+0.055)/1.055,vec3f(2.4)), s/12.92, s<=vec3f(0.04045));
}
fn srgb(c:vec3f) -> vec3f {
    return select(pow(c,vec3f(1./2.4))*1.055-0.055, c*12.92, c<=vec3f(0.0031308));
}

@fragment
fn studio(s:Surface) -> @location(0) vec4f {
    let v = normalize(view.eye.xyz-s.world);
    let n0 = s.normal * inverseSqrt(max(1.e-24,dot(s.normal,s.normal)));
    let n = select(-n0,n0,dot(n0,v)>=0.);
    let key = normalize(vec3f(-0.53,0.78,0.42));
    let fill = normalize(vec3f(0.76,0.48,-0.57));
    let sky = mix(vec3f(0.16,0.125,0.155),vec3f(0.50,0.57,0.70),n.y*0.5+0.5);
    let wrap = max((dot(n,key)+0.16)/1.16,0.);
    let rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
    let back = max(dot(n,fill),0.);
    let diffuse = sky+vec3f(0.78,0.71,0.62)*wrap+vec3f(0.16,0.24,0.40)*back;
    let glint = pow(max(dot(normalize(key+v),n),0.),48.);
    let color = linear(s.color)*diffuse + vec3f(1.,0.94,0.85)*glint*0.16
        + vec3f(0.55,0.74,1.)*rim*(0.026+0.19*back);
    return vec4f(select(srgb(color),color,view.settings.w>0.5),1.);
}
