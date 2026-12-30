// Camera-space ray tracing and linear radiance resolve.
const display = `vec3 display(vec3 x){
 if(outputMode.x<0.)return x;
 mat3 a=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777);
 mat3 b=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
 vec3 v=a*(x*(outputMode.x/0.6));
 return clamp(b*((v*(v+.0245786)-.000090537)/(v*(.983729*v+.432951)+.238081)),0.,1.);
}
`;

const inputs =
  `
varying vec2 vUv;
uniform sampler2D sceneMap;
uniform sampler2D depthMap;
uniform sampler2D materialMap;
uniform vec2 focal;
uniform float cameraNear;
uniform vec2 pixelSize;
uniform vec4 controls;
uniform vec4 composite;
uniform vec2 outputMode;
uniform vec3 bgInner;
uniform vec3 bgOuter;
uniform vec2 radial;
vec3 unpackOct(vec2 xy){
 vec2 f=xy*2.-1.;
 vec3 v=vec3(f,1.-abs(f.x)-abs(f.y));
 v.xy+=mix(vec2(1.),vec2(-1.),step(vec2(0.),f))*max(-v.z,0.);
 return normalize(v);
}
vec2 projectRay(vec3 p){return 0.5+0.5*focal*p.xy/max(0.0001,-p.z);}
` +
  display +
  `
vec3 sourceAt(vec2 uv){
 float z=texture2D(depthMap,uv).a;
 if(radial.y>0. && z>65500.)return mix(bgInner,bgOuter,(length(uv-.5)-radial.x)*radial.y);
 return texture2D(sceneMap,uv).rgb;
}
`;
export const trace =
  inputs +
  `
uniform sampler2D previousColor;
uniform sampler2D previousDepth;
uniform sampler2D motionMap;
uniform float motionValid;
uniform mat4 previousClipFromView;
uniform float historyValid;

// Reproject a hit in camera space. Test each of the four color taps against
// its own depth before interpolation. Missing or newly visible taps use the
// current frame, so a foreground edge cannot bleed onto the background.
vec3 incident(vec2 uv){
 vec3 current=sourceAt(uv);
 if(historyValid<.5)return current;
 float z=texture2D(depthMap,uv).a;
 vec3 viewPosition=vec3((uv*2.-1.)/focal,-1.)*z;
 vec4 clip=previousClipFromView*vec4(viewPosition,1.);
 // Deformed and rigid meshes override camera-only reprojection at the ray hit, never
 // at the reflector. A moving surface behind a static occluder has a
 // different current depth and cannot claim the occluder's pixels.
 if(motionValid>.5){
   vec4 motion=texture2D(motionMap,uv);
   if(motion.z!=0. && abs(motion.w-z)<=max(.001,z*.001)){
     clip=vec4(motion.xy,0.,motion.z);
   }
 }
 if(clip.w<=0.)return current;
 vec2 oldUv=.5+.5*clip.xy/clip.w;
 if(min(oldUv.x,oldUv.y)<0. || max(oldUv.x,oldUv.y)>1.)return current;
 vec2 coord=oldUv/pixelSize-.5;
 vec2 f=fract(coord);
 vec3 delta=vec3(0.);
 for(int j=0;j<4;j++){
    vec2 corner=vec2(float(j%2),float(j/2));
    vec2 tap=(floor(coord)+corner+.5)*pixelSize;
    float oldZ=texture2D(previousDepth,tap).a;
    if(oldZ>=65500. || abs(oldZ-clip.w)>max(.001,.005*clip.w))continue;
    vec2 bilinear=mix(1.-f,f,corner);
    vec3 prior=texture2D(previousColor,tap).rgb;
    // Reject large lighting or material changes even at identical depth.
    vec3 change=(prior-current)/(vec3(.05)+max(prior,current));
    float confidence=1.-smoothstep(.08,.4,length(change));
    delta+=(prior-current)*confidence*bilinear.x*bilinear.y;
 }
 return current+delta*.5;
}

void main(){
 float z=texture2D(depthMap,vUv).a;
 vec4 mr=texture2D(materialMap,vUv);
 vec3 N=unpackOct(mr.xy);
 vec3 P=vec3((2.*vUv-1.)/focal,-1.)*z;
 vec3 R=reflect(normalize(P),N);

 float incidence=max(dot(-normalize(P),N),.0001);
 float range=controls.z;
 float thickness=controls.w;
 float weight=0.;
 vec2 hit=vUv;
 if(z<65500.&&mr.b>.001&&controls.y>0.&&range>0.){
   // Uniform pixel spacing with a perspective-correct view-space distance.
   float reach=range/incidence;
   if(R.z>0.) reach=min(reach,(z-cameraNear)/R.z);
   vec3 end=P+R*reach;
   vec2 dir=projectRay(end)-vUv;
   vec2 limit=mix(vUv,1.-vUv,step(vec2(0.),dir))/max(abs(dir),vec2(.000001));
   float fraction=min(1.,min(limit.x,limit.y));
   vec2 pixels=abs(dir*fraction/pixelSize);
   float steps=clamp(floor(max(pixels.x,pixels.y)*controls.x),1.,256.);
   float prev=0.;
   for(int i=1;i<=256;i++){
     if(float(i)>=steps)break;
     float s=fraction*float(i)/steps;
     float d=reach*s*z/max(.0001,mix(-end.z,z,s));
     vec3 p=P+d*R;
     vec2 q=projectRay(p);
     if(p.z>=0. || min(q.x,q.y)<0. || max(q.x,q.y)>1.)break;
     float delta=-p.z-texture2D(depthMap,q).a;
     float upper=d;
     if(delta>=0. && length((q-vUv)/pixelSize)>1.5){
       if(composite.y>0.5 && prev>0.){
         vec3 front=P+prev*R;
         if(-front.z<texture2D(depthMap,projectRay(front)).a){
           for(int j=0;j<5;j++){
             float mid=(prev+d)*0.5;
             vec3 pt=P+mid*R;
             if(-pt.z<texture2D(depthMap,projectRay(pt)).a)prev=mid;
             else d=mid;
           }
         }
       }
       q=projectRay(P+R*d);
       vec3 samplePos=vec3((2.*q-1.)/focal,-1.)*texture2D(depthMap,q).a;
       float gap=length(cross(R,samplePos-P));
       // Three pixel footprints at the candidate depth, in view units.
       float minGap=6.*(-samplePos.z)*pixelSize.x/focal.x;
       if(gap>max(thickness,minGap)||length((q-vUv)/pixelSize)<=1.5||
          dot(R,unpackOct(texture2D(materialMap,q).xy))>=0.){
          prev=upper;
          continue;
       }
       hit=q;
       float ratio=clamp(1.-dot(samplePos-P,N)/range,0.,1.);
       weight=ratio*ratio;
       break;
     }
     prev=d;
   }
 }
 vec3 light=weight>0.?incident(hit)*weight:vec3(0.);
 float luminance=dot(light,vec3(.2126,.7152,.0722));
 gl_FragColor=vec4(light*min(1.,10./max(luminance,.0001)),weight);
}`;

// Like SSRNode's mirror path, every level samples the full-resolution
// hit radiance directly. Repeated downsampling would blur coverage twice.
export const filterReflection = `
varying vec2 vUv;
uniform sampler2D source;
uniform vec2 stride;
uniform float kernel;
void main(){
  vec4 sum=vec4(0.);
  for(int j=-3;j<=3;++j){
    if(abs(float(j))>kernel)continue;
    for(int i=-3;i<=3;++i){
      if(abs(float(i))<=kernel)
        sum+=texture2D(source,vUv+vec2(float(i),float(j))*stride);
    }
  }
  float width=kernel*2.+1.;
  gl_FragColor=sum/(width*width);
}`;

// Filter premultiplied radiance and coverage together in the receiver plane.
// Filtering beauty at the hit alone leaves hard edges around missed rays.
export const resolve =
  inputs +
  `
uniform sampler2D reflectionMap;
uniform sampler2D reflection1;
uniform sampler2D reflection2;
uniform sampler2D reflection3;
uniform sampler2D reflection4;
vec4 layer(float level){
 if(level<0.5)return texture2D(reflectionMap,vUv);
 if(level<1.5)return texture2D(reflection1,vUv);
 if(level<2.5)return texture2D(reflection2,vUv);
 if(level<3.5)return texture2D(reflection3,vUv);
 return texture2D(reflection4,vUv);
}
void main(){
 vec4 mr=texture2D(materialMap,vUv);
 vec4 reflected=texture2D(reflectionMap,vUv);
 if(mr.b>0.&&composite.x>0.){
    float level=4.*mr.a*mr.a;
    vec4 soft=mix(layer(floor(level)),layer(ceil(level)),fract(level));
    reflected=mix(reflected,soft,composite.x);
 }
 vec3 base=sourceAt(vUv);
 float strength=texture2D(depthMap,vUv).a<65500.?mr.b*controls.y:0.;
 float coverage=reflected.a*strength;
 vec3 tint=texture2D(depthMap,vUv).rgb;
 vec3 shaded=base*(1.-coverage)+reflected.rgb*tint*strength;
 if(outputMode.y==1.)shaded=reflected.rgb*strength;
 gl_FragColor=vec4(composite.z>0.?shaded:display(shaded),1.);
 #include <colorspace_fragment>
 if(outputMode.y==2.)gl_FragColor=vec4(vec3(coverage),1.);
}`;

// Filter the composite, not the unreflected background. Estimate subpixel
// coverage from the distance to both endpoints of a one-pixel stair step.
// Flat runs have no endpoint on either side and retain their original color.
export const antialias =
  `
varying vec2 vUv;
uniform sampler2D sceneMap;
uniform vec2 pixelSize;
uniform vec2 outputMode;
` +
  display +
  `
float luma(vec2 uv){
  return dot(texture2D(sceneMap,uv).rgb,vec3(.2126,.7152,.0722));
}
float extent(vec2 tangent, vec2 normal, float mid, float contrast){
  for(int i=1; i<=8; i++){
    vec2 q=vUv+float(i)*tangent;
    float delta=(luma(q)+luma(q+normal))*.5-mid;
    if(abs(delta)>abs(contrast)*.25)
      return (delta*contrast>0.?1.:-1.)*float(i);
  }
  return -9.;
}
void main(){
  vec2 x=vec2(pixelSize.x,0.), y=vec2(0.,pixelSize.y);
  vec3 rgb=texture2D(sceneMap,vUv).rgb;
  float c=dot(rgb,vec3(.2126,.7152,.0722));
  float w=luma(vUv-x)-c,e=luma(vUv+x)-c;
  float s=luma(vUv-y)-c,n=luma(vUv+y)-c;
  vec2 axis=abs(w+e)>abs(s+n)?x:y;
  bool horizontal=axis.x>0.;
  float lo=horizontal?w:s,hi=horizontal?e:n;
  float diff=abs(lo)>abs(hi)?lo:hi;
  if(abs(diff)>max(.04,.1*c)){
    vec2 crossStep=abs(lo)>abs(hi)?-axis:axis;
    vec2 along=horizontal?y:x;
    float a=extent(along,crossStep,c+.5*diff,diff);
    float b=extent(-along,crossStep,c+.5*diff,diff);
    float nearEnd=abs(a)<abs(b)?a:b;
    if(nearEnd>0.){
      float weight=.5-(nearEnd-.5)/(abs(a)+abs(b)-1.);
      rgb=mix(rgb,texture2D(sceneMap,vUv+crossStep).rgb,weight);
    }
  }
  gl_FragColor=vec4(display(rgb),1.);
  #include <colorspace_fragment>
}`;
