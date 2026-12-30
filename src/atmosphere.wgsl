// Rayleigh / Mie sky and cloud slab adapted from the three.js r188 Sky addon
// (MIT, see tools/compare/THREE-LICENSE.txt). Shared by the camera and by
// the environment compute pass. Directions point from the viewer to the sky.
struct Atmosphere {
    sun: vec4f,          // normalized direction, solar radius multiplier
    air: vec4f,          // Rayleigh, turbidity, aerosol coefficient and anisotropy
    aerosol: vec4f,      // extinction tint and spectral anisotropy spread
    scatter: vec4f,      // single-scattering albedo, ozone density
    ozone: vec4f,        // absorption spectrum, solar disc visibility
    clouds: vec4f,       // scale, elapsed time * speed, coverage, density
    layer: vec4f,        // elevation, enabled, reserved
}

// Analytic tile with the same gradient lattice as the upstream noise map.
// Fade unresolved octaves using the angular footprint on the curved slab.
fn sky_gradient(cell:vec2f) -> vec2f {
    let i=vec2f(vec2i(cell)&vec2i(31));
    var p=fract(i.xyx*vec3f(.1031,.103,.0973));
    p+=vec3f(dot(p,p.yzx+vec3f(33.33)));
    return fract((p.xx+p.yz)*p.zy)*2.-vec2f(1.);
}
fn sky_noise(pos:vec2f, scale:f32)->f32 {
    if(scale>=1.5){return 0.;}
    let i=floor(pos);
    let f=fract(pos);
    let u=f*f*f*(f*(f*6.-vec2f(15.))+vec2f(10.));
    let x=vec2f(1.,0.);
    let y=x.yx;
    let a=mix(dot(sky_gradient(i),f),dot(sky_gradient(i+x),f-x),u.x);
    let b=mix(dot(sky_gradient(i+y),f-y),dot(sky_gradient(i+vec2f(1.)),f-vec2f(1.)),u.x);
    return 1.6*mix(a,b,u.y)*(1.-smoothstep(.06,1.5,scale));
}
fn weather_cell(cell:vec2f)->f32 {
    var p=fract(cell.xyx*.1031);
    p+=vec3f(dot(p,p.yzx+vec3f(33.33)));
    return fract((p.x+p.y)*p.z);
}
fn weather(pos:vec2f)->f32 {
    let i=floor(pos);
    let u=smoothstep(vec2f(0.),vec2f(1.),fract(pos));
    let a=mix(weather_cell(i),weather_cell(i+vec2f(1.,0.)),u.x);
    let b=mix(weather_cell(i+vec2f(0.,1.)),weather_cell(i+vec2f(1.)),u.x);
    return 2.*mix(a,b,u.y)-1.;
}
fn sky_octave(p:vec2f,drift:f32)->vec2f {
    return (p*.8+p.yx*vec2f(.6,-.6))*2.08+vec2f(drift);
}
fn sky_macro(p:vec2f,drift:f32,scale:f32)->f32 {
    return .5+.396*sky_noise(p,scale)+.198*sky_noise(sky_octave(p,drift),scale*2.08);
}
fn sky_tower(c:f32)->f32 {
    return 2.25*c/(1.+1.25*c);
}
fn sky_clouds(a:Atmosphere,d:vec3f,pixel:f32,ambient:vec3f,sunlight_rgb:vec3f)->vec4f {
    let coverage=a.clouds.z;
    let density=a.clouds.w;
    let elevation=1.-.9*a.layer.x;
    let h=d.y;
    let sun_angle=max(a.sun.y,0.);
    let sun_dot=dot(a.sun.xyz,d);
    let thickness=.26*mix(.45,1.,smoothstep(.02,.20,h));
    let shell=sqrt(h*h+.015);
    let base=2./(shell+h);
    let top=2.*(1.+thickness)/(sqrt(h*h+.015*(1.+thickness))+h);
    let s=a.clouds.x*600.;
    let drift=a.clouds.y*200.;
    let p=d.xz*(s/elevation);
    let lo=p*base+vec2f(drift*3.);
    let hi=p*top+vec2f(drift*3.)+vec2f(.75,.30)*s;
    let footprint=pixel*s*base*max(1.,h+(1.-h*h)*.5*base*(1.+h/shell))/elevation;
    let b=sky_macro(lo,drift,footprint);
    let envelope=coverage*(1.-coverage);
    if(b+.34<1.-coverage-.75*envelope){return vec4f(0.);}
    let threshold=1.-clamp(coverage+weather((lo+hi)*.125+vec2f(2.1,1.3))*envelope*.65,0.,1.);
    if(threshold>=.995 || b+.34<threshold){return vec4f(0.);}
    let t=sky_macro(hi,drift,footprint);
    if(max(b,t)+.24<=threshold){return vec4f(0.);}
    let peak=clamp(.5+.45*(t-b)/(abs(t-b)+.12),.15,.82);
    let probe=mix(peak,.18,.8*smoothstep(threshold-.12,threshold+.18,b));
    let hit=sky_octave(sky_octave(mix(lo,hi,probe),drift),drift);
    let next=sky_octave(hit,drift);
    let detail=smoothstep(.025,.24,h);
    var offset=.12*sky_noise(hit,footprint*4.3264)+detail*.06*sky_noise(next,footprint*8.999);
    let mid=max(b,t)+offset;
    if(detail>.01 && mid+.1>threshold){
        let s5=sky_octave(next,drift);
        let s6=(s5*.8+s5.yx*vec2f(.6,-.6))*2.15-vec2f(drift*.7);
        let n5=sky_noise(s5,footprint*18.72);
        let n6=sky_noise(s6,footprint*40.25);
        let billow=(.66*abs(n5)+.34*abs(n6)-.46)*1.45;
        offset+=detail*mix(.09*mix(n5,n6,.35),.16*billow,smoothstep(threshold-.01,threshold+.15,mid));
    }
    let field=clamp(vec2f(b,t)+offset*(vec2f(.9,1.2)-vec2f(.3,.4)*clamp(vec2f(b,t),vec2f(0.),vec2f(1.))),vec2f(0.),vec2f(1.));
    if(max(field.x,field.y)<=threshold){return vec4f(0.);}
    let depth=max(.18,.88*(1.-threshold));
    let sigma=density*5.5*mix(1.,1./max(.28,h),.55);
    var column=vec4f(0.);
    var vis=1.;
    for(var i=0;i<4;i++){
        let height=(f32(i)+.5)*.25;
        let f=mix(field.x,field.y,height);
        let k=clamp((f-threshold)/depth,0.,1.);
        let tower=sky_tower(k);
        let local=k*(.45+.75*smoothstep(0.,.13,height))*smoothstep(0.,.32,tower-height+.07);
        let optical=local*sigma;
        let step_t=1./(1.+optical+.5*optical*optical);
        column+=vec4f(vec3f(height,tower,f)*(vis*(1.-step_t)),local);
        vis*=step_t;
    }
    let tau=column.w*sigma;
    let alpha=(1.-exp(-tau))*smoothstep(0.,.015+.03*a.layer.x,h);
    if(alpha<=.001){return vec4f(0.);}
    let avg=column.xyz/max(1.-vis,.0001);
    let along=mix(.95,.50,sun_angle)*(1.15-.5*avg.x);
    let sample_pos=mix(lo,hi,avg.x)+a.sun.xz*(along*s/elevation);
    let shadow=.5+.72*(.58*sky_noise(sample_pos,footprint)+.32*sky_noise(sky_octave(sample_pos,drift),footprint*2.08));
    let rel=clamp((shadow-threshold)/depth,0.,1.);
    let over=max(0.,avg.y-avg.x);
    let attenuation=density*(.70+1.30*density)*(3.8*max(0.,sky_tower(rel)-avg.x-.26*sun_angle)+6.*max(0.,shadow-avg.z)+over*mix(.8,3.,sun_angle)+.8*rel);
    let phase=mix(.9375*pow(1.0625+.5*sun_dot,-1.5),min(4.5,.4816*pow(1.5184-1.44*sun_dot,-1.5)),.6);
    let powder=1.-.36*exp(-tau*1.3)*(1.-max(0.,sun_dot));
    let energy=exp(-attenuation)*phase*powder+.48/(1.+.32*attenuation)*mix(1.,min(phase,1.3),.28);
    let access=exp(-over*(.65+1.65*density))*mix(.72,1.,avg.x);
    let bounce=mix(mix(.42,.20,density),1.08,access);
    let sun=sunlight_rgb*mix(.011,.028,smoothstep(0.,.5,sun_angle));
    return vec4f((ambient*bounce+sun*energy)*max(.03,smoothstep(-.1,.02,a.sun.y)),alpha);
}

fn sky_radiance(a:Atmosphere,d:vec3f,pixel:f32)->vec3f {
    let y=max(0.,d.y);
    let sun_cos=clamp(a.sun.y,-1.,1.);
    let air=1./(y+.02739/(1.+y*(18.6+26.*y)));
    let ray=vec3f(5.804543e-6,1.35629114e-5,3.02659025e-5)*max(0.,a.air.x+min(0.,exp(sun_cos)-1.));
    let mie=.00035406136*a.air.y*a.air.z*a.aerosol.rgb;
    let extinction=ray*8400.+mie*1250.;
    let trans=exp(-air*extinction);
    let energy=1000.*max(0.,1.-exp((acos(sun_cos)-1.611073)/1.5));
    let ozone=-.016*a.scatter.w*inverseSqrt(pow(max(0.,sun_cos),2.)+.004);
    let sun=energy*exp(ozone*a.ozone.rgb);
    let weight=sun/max(ray+mie,vec3f(1e-12));
    let cosine=clamp(dot(a.sun.xyz,d),-1.,1.);
    let g=clamp(a.air.w+vec3f(-1.,0.,1.)*a.aerosol.w,vec3f(-.99),vec3f(.99));
    let mu=.5+.5*cosine*smoothstep(-.15,0.,d.y);
    let beta=ray*(.059683104*(1.+mu*mu));
    let phase=pow(max(vec3f(.0001),vec3f(1.)-2.*g*cosine+g*g),vec3f(-1.5));
    let scatter=mie*a.scatter.rgb*.07957747;
    let power=weight*(beta+scatter*(vec3f(1.)-g*g)*phase*smoothstep(-.06,0.,d.y));
    let up=vec3f(0.,.0003,.00075);
    let horizon=pow(clamp(1.-sun_cos,0.,1.),5.);
    let sky=up+.04*pow(max(vec3f(0.),power*(vec3f(1.)-trans)),vec3f(1.5))*mix(vec3f(1.),sqrt(max(vec3f(0.),power*trans)),horizon);
    let radius=.009308389*a.sun.w;
    let dark=select(0.,clamp(1.-2.*(1.-cosine)/max(radius*radius,1e-14),0.,1.),radius>0.);
    let limb=vec3f(.561,.479,.3568)+sqrt(dark)*vec3f(.6585,.7815,.9648);
    let disc=760.*a.ozone.w*limb*smoothstep(0.,.1,dark)*smoothstep(-.002,.002,d.y);
    var rgb=sky+.004*trans+disc*min(sun*trans,vec3f(80.));
    if(y>0. && a.clouds.z>0. && a.clouds.w>0.){
        let alt=max(0.,sun_cos+.03);
        let beam=sun*exp(-(ray*4600.+mie*190.)*(2./(alt+sqrt(alt*alt+.012))));
        let amb=up+.04*pow(max(vec3f(0.),weight*(ray*.089524655+scatter)*(vec3f(1.)-trans)),vec3f(1.5));
        let cloud=sky_clouds(a,d,pixel,amb,beam);
        let bottom=mix(.35,.08,a.layer.x);
        let optical=ray*8400.*bottom+mie*1250.*min(1.,bottom*2.5);
        let through=exp(-air*dot(optical,vec3f(.2126,.7152,.0722)));
        rgb=mix(rgb,mix(sky,cloud.rgb,through),cloud.a);
    }
    return clamp(rgb,vec3f(0.),vec3f(65504.));
}
