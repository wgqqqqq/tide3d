// Column-major transforms match Object3D.matrixWorld.
struct Cameras {
    view: mat4x4f,
    light: mat4x4f,
};
@group(0) @binding(0) var<uniform> cameras: Cameras;
@group(0) @binding(1) var occluders: texture_depth_2d;
@group(0) @binding(2) var cmp: sampler_comparison;

struct Box {
    @location(0) x: vec4f,
    @location(1) y: vec4f,
    @location(2) z: vec4f,
    @location(3) t: vec4f,
    @location(4) color: vec4f,
};
struct Surface {
    @builtin(position) clip: vec4f,
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
    @location(2) color: vec3f,
};
const quad = array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(1,1),
                             vec2f(-1,-1),vec2f(1,1),vec2f(-1,1));
fn vertex(b: Box, i: u32) -> Surface {
    let axes = mat3x3f(b.x.xyz,b.y.xyz,b.z.xyz);
    let axis = i / 12u;
    let side = select(-1.,1.,(i/6u)%2u==1u);
    let n = axes[axis] * side;
    let u = axes[(axis+1u)%3u] * side;
    let v = axes[(axis+2u)%3u];
    let q = quad[i%6u];
    let p = b.t.xyz + (n + u*q.x + v*q.y)*0.5;
    return Surface(cameras.view*vec4f(p,1.), p, normalize(n), b.color.rgb);
}
@vertex fn lamp(b:Box,@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
    return cameras.light*vec4f(vertex(b,i).position,1.);
}
@vertex fn camera(b:Box,@builtin(vertex_index) i:u32) -> Surface {
    return vertex(b,i);
}
@fragment fn paint(s:Surface) -> @location(0) vec4f {
    let p = cameras.light*vec4f(s.position+s.normal*0.015,1.);
    let uv = vec2f(0.5)+vec2f(0.5,-0.5)*p.xy;
    var sun = 0.;
    for(var j=-1;j<=1;j++){
        for(var k=-1;k<=1;k++){
            sun += textureSampleCompareLevel(occluders,cmp,uv+vec2f(f32(j),f32(k))/2048.,p.z-0.0002)/9.;
        }
    }
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { sun=1.; }
    let light = max(0.,dot(s.normal,normalize(vec3f(-7.,11.,4.))));
    let ambient = vec3f(0.66,0.72,0.86)+0.09*s.normal.y;
    let rgb = s.color*(ambient + vec3f(0.37,0.32,0.20)*light*sun);
    return vec4f(finish_color(s, sun, rgb), 1.);
}
