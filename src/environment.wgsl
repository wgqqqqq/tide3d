// PMREM filtering adapted from three.js r188 (MIT, see tools/compare/THREE-LICENSE.txt).
// Source levels are ordinary box-filtered mips. The separate radiance
// cube goes from a mirror at level 0 to cosine irradiance / pi at 8x8.
@group(0) @binding(0) var source: texture_cube<f32>;
@group(0) @binding(1) var filtering: sampler;
@group(0) @binding(2) var output_map: texture_storage_2d_array<rgba16float,write>;
@group(0) @binding(3) var<uniform> params: vec4f; // PMREM: roughness, Gaussian sigma, integration LOD, 0. Background: falloff, radius, LOD, spacing.

fn direction(face:u32, uv:vec2f) -> vec3f {
    switch face {
        case 0u: { return vec3f(1.,-uv.y,-uv.x); }
        case 1u: { return vec3f(-1.,-uv.y,uv.x); }
        case 2u: { return vec3f(uv.x,1.,uv.y); }
        case 3u: { return vec3f(uv.x,-1.,-uv.y); }
        case 4u: { return vec3f(uv.x,-uv.y,1.); }
        default: { return vec3f(-uv.x,-uv.y,-1.); }
    }
}

fn tangent(n:vec3f) -> vec3f {
    let up=select(vec3f(1.,0.,0.),vec3f(0.,0.,1.),abs(n.z)<0.999);
    return normalize(cross(up,n));
}

// Truncated inverse-CDF spiral in the tangent plane, reweighted for solid angle.
fn gaussian(n:vec3f, sigma:f32) -> vec3f {
    let t=tangent(n);
    let b=cross(n,t);
    let limit=min(3.,3.14159265/sigma);
    let mass=1.-exp(-0.5*limit*limit);
    var total=vec4f(0.);
    for (var i=0u;i<20u;i++) {
        let theta=sigma*sqrt(-2.*log(1.-mass*(f32(i)+0.5)/20.));
        let phi=f32(i)*2.39996323;
        let d=n*cos(theta)+(t*cos(phi)+b*sin(phi))*sin(theta);
        total+=vec4f(textureSampleLevel(source,filtering,d,0.).rgb,1.)*(sin(theta)/theta);
    }
    return total.rgb/total.w;
}

// V=N. Each Hammersley tap reads the footprint of its own probability
// density, with half a mip of bias to suppress aliasing of small emitters.
fn ggx(n:vec3f, alpha:f32) -> vec3f {
    let t=tangent(n);
    let b=cross(n,t);
    let a2=alpha*alpha;
    let bias=log2(f32(textureDimensions(source).x))+0.5*log2(6./(256.*a2))+0.5;
    var total=vec4f(0.);
    for (var i=0u;i<256u;i++) {
        let u=f32(i)/256.;
        let q=1./(1.-u+a2*u);
        let nl=(1.-u-a2*u)*q;
        if(nl<=0.){ break; }
        let phi=f32(reverseBits(i))*1.46291808e-9;
        let d=n*nl+(t*cos(phi)+b*sin(phi))*(2.*alpha*sqrt(u*(1.-u))*q);
        let lod=max(0.,log2(a2*q)+bias);
        total+=vec4f(textureSampleLevel(source,filtering,d,lod).rgb,1.)*nl;
    }
    return total.rgb/total.w;
}

// The three broadest lobes sum a complete 16x16 source mip. Pair opposite
// texels, and account for the solid angle subtended by each cube texel.
fn integrate(n:vec3f,alpha:f32) -> vec3f {
    let a2=alpha*alpha;
    var total=vec4f(0.);
    for (var face=0u;face<6u;face+=2u) {
        for (var y=0u;y<16u;y++) {
            for (var x=0u;x<16u;x++) {
                let d=direction(face,(vec2f(f32(x),f32(y))+0.5)/8.-1.);
                let inv=inverseSqrt(dot(d,d));
                let cosine=dot(n,d);
                let nl=abs(cosine)*inv;
                let denom=1.+a2+(a2-1.)*nl;
                let weight=nl*inv*inv*inv/(denom*denom);
                let light=textureSampleLevel(source,filtering,select(-d,d,cosine>=0.),params.z);
                total+=vec4f(light.rgb,1.)*weight;
            }
        }
    }
    return total.rgb/total.w;
}

// Angular Gaussian derived from three.js r188 BackgroundBlurGenerator.
// A tangent disk works for narrow lobes. For a wide lobe integrate all
// six faces of the coarse source mip instead, weighted by solid angle.
fn sky_blur(n:vec3f)->vec3f {
    let falloff=params.x;
    let radius=i32(params.y);
    let spacing=params.w;
    var total=vec4f(0.);
    if(radius>0){
        let t=tangent(n);
        let b=cross(n,t);
        for(var i=-radius;i<=radius;i++){
            let limit=i32(sqrt(f32(radius*radius-i*i)+.5));
            let row=n+t*(spacing*f32(i));
            for(var j=-limit;j<=limit;j++){
                let d=row+b*(spacing*f32(j));
                let m=max(abs(d.x),max(abs(d.y),abs(d.z)));
                let lod=params.z-2.*log2(min(m,1.));
                let r2=f32(i*i+j*j)*spacing*spacing;
                let theta=atan(sqrt(r2));
                let inv=inverseSqrt(1.+r2);
                let weight=exp(falloff*theta*theta)*inv*inv*inv;
                total+=vec4f(textureSampleLevel(source,filtering,d,lod).rgb,1.)*weight;
            }
        }
    } else {
        for(var face=0u;face<6u;face++){
            for(var y=0u;y<32u;y++){
                for(var x=0u;x<32u;x++){
                    let d=direction(face,(vec2f(f32(x),f32(y))+.5)*spacing-1.);
                    let inv=inverseSqrt(dot(d,d));
                    let theta=acos(clamp(dot(n,d)*inv,-1.,1.));
                    let weight=exp(falloff*theta*theta)*inv*inv*inv;
                    total+=vec4f(textureSampleLevel(source,filtering,d,params.z).rgb,1.)*weight;
                }
            }
        }
    }
    return total.rgb/total.w;
}

@compute @workgroup_size(8,8)
fn prefilter(@builtin(global_invocation_id) id:vec3u) {
    let size=textureDimensions(output_map);
    if(any(id.xy>=size)){ return; }
    let uv=(vec2f(id.xy)+0.5)*2./vec2f(size)-1.;
    let n=normalize(direction(id.z,uv));
    let alpha=params.x*params.x;
    var c:vec3f;
    if(params.w>0.) { c=sky_blur(n); }
    else if(params.y>0.) { c=gaussian(n,params.y); }
    else if(params.x==0.) { c=textureSampleLevel(source,filtering,n,0.).rgb; }
    else if(size.x<=32u) { c=integrate(n,alpha); }
    else { c=ggx(n,alpha); }
    textureStore(output_map,vec2i(id.xy),i32(id.z),vec4f(min(c,vec3f(65504.)),1.));
}
