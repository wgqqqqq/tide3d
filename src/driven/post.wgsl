// All intermediate passes operate in linear light. The final pass owns
// display conversion, including surfaces without hardware sRGB encoding.
struct Settings { exposure:f32, strength:f32, threshold:f32, srgb:f32 }
@group(0) @binding(0) var source:texture_2d<f32>;
@group(0) @binding(1) var glow:texture_2d<f32>;
@group(0) @binding(2) var bilinear:sampler;
@group(0) @binding(3) var<uniform> settings:Settings;
struct Pixel {
    @builtin(position) position:vec4f,
    @location(0) uv:vec2f,
}

@vertex fn triangle(@builtin(vertex_index) index:u32)->Pixel {
    let p=vec2f(f32(index&1u)*2.,f32(index>>1u)*2.);
    return Pixel(vec4f(p*vec2f(2.,-2.)+vec2f(-1.,1.),0.,1.),p);
}

fn bright(uv:vec2f)->vec3f {
    let c=textureSampleLevel(source,bilinear,uv,0.).rgb;
    let peak=max(max(c.x,c.y),c.z);
    let gate=max(peak-settings.threshold,0.)/max(peak,0.0001);
    return min(c*gate,vec3f(128.));
}

// Extract before averaging so tiny highlights survive the reduction.
@fragment fn prefilter(p:Pixel)->@location(0) vec4f {
    let d=1./vec2f(textureDimensions(source));
    let c=bright(p.uv+d)+bright(p.uv-d)+bright(p.uv+vec2f(d.x,-d.y))+bright(p.uv+vec2f(-d.x,d.y));
    return vec4f(0.25*c,1.);
}

fn blur(uv:vec2f,axis:vec2f)->vec4f {
    let d=axis/vec2f(textureDimensions(source));
    var rgb=textureSampleLevel(source,bilinear,uv,0.).rgb*0.227027;
    for (var i=0;i<2;i++){
        let dx=d*select(1.384615,3.230769,i==1);
        let w=select(0.316216,0.070270,i==1);
        rgb+=w*(textureSampleLevel(source,bilinear,uv-dx,0.).rgb+textureSampleLevel(source,bilinear,uv+dx,0.).rgb);
    }
    return vec4f(rgb,1.);
}

@fragment fn horizontal(p:Pixel)->@location(0) vec4f {return blur(p.uv,vec2f(1.,0.));}
@fragment fn vertical(p:Pixel)->@location(0) vec4f {return blur(p.uv,vec2f(0.,1.));}

// Fitted ACES-style curve, bounded to avoid overflow for bright HDR sources.
fn filmic(c:vec3f)->vec3f {
    let x=clamp(c,vec3f(0.),vec3f(65504.));
    return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),vec3f(0.),vec3f(1.));
}
@fragment fn display(p:Pixel)->@location(0) vec4f {
    var color=textureSampleLevel(source,bilinear,p.uv,0.).rgb;
    if(settings.strength>0.){color+=settings.strength*textureSampleLevel(glow,bilinear,p.uv,0.).rgb;}
    color=filmic(settings.exposure*color);
    if(settings.srgb<0.5){
        color=select(1.055*pow(color,vec3f(1./2.4))-0.055,12.92*color,color<=vec3f(0.0031308));
    }
    return vec4f(color,1.);
}

// Adjacent mip views are disjoint. At even sizes the linear sampler
// averages exactly four source texels, including highlights above white.
@fragment fn downsample(p:Pixel)->@location(0) vec4f {
    return textureSampleLevel(source,bilinear,p.uv,0.);
}
