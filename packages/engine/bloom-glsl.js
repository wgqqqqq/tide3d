// Shader text shared by the SDK and the independent WebGL control.
export const acesCurve = `
vec3 tideAces(vec3 c,float exposure){
    mat3 toAP1=mat3(0.59719,0.07600,0.02840,
                    0.35458,0.90834,0.13383,
                    0.04823,0.01566,0.83777);
    mat3 toRGB=mat3(1.60475,-0.10208,-0.00327,
                    -0.53108,1.10813,-0.07276,
                    -0.07367,-0.00605,1.07602);
    vec3 v=toAP1*min(c*(exposure/0.6),vec3(65504.0));
    vec3 a=v*(v+0.0245786)-0.000090537;
    vec3 b=v*(0.983729*v+0.432951)+0.238081;
    return clamp(toRGB*(a/b),0.0,1.0);
}`;
export const displayTransform = `
${acesCurve}
uniform float displayExposure;
vec3 toDisplay(vec3 c){
  c=clamp(c,0.,65504.);
  if(displayExposure<=-2.){
    c*=(-2.-displayExposure);
    float low=min(c.r,min(c.g,c.b));
    c-=low<.08?low-6.25*low*low:.04;
    float peak=max(c.r,max(c.g,c.b));
    if(peak>=.76){
      float value=1.-.0576/(peak-.52);
      c=mix(vec3(value),c*(value/peak),1./(1.+.15*(peak-value)));
    }
  }else if(displayExposure>=0.0){
    c=tideAces(c,displayExposure);
  }
  vec3 high=1.055*pow(c,vec3(1.0/2.4))-0.055;
  return mix(c*12.92,high,step(vec3(0.0031308),c));
}`;

export const bright = `
uniform float threshold;
uniform vec2 strideUv;
vec3 selectLight(vec2 pos) {
  vec3 c=texture2D(imageMap,pos).rgb;
  float peak=max(c.r,max(c.g,c.b));
  return c*(max(peak-threshold,0.0)/max(peak,0.00001));
}
void main(){
  vec2 d=strideUv;
  vec2 other=d*vec2(1.0,-1.0);
  vec3 sum=selectLight(vUv+d)+selectLight(vUv-d)+selectLight(vUv+other)+selectLight(vUv-other);
  gl_FragColor=vec4(sum*0.25,1.0);
}`;

export const blur = `
uniform vec2 axis;
uniform float sigma;
void main(){
  vec3 c=texture2D(imageMap,vUv).rgb;
  float total=1.0;
  // Consecutive taps share a bilinear lookup. Radius changes the weights,
  // never the texel spacing, so a wider halo cannot skip thin light sources.
  for(int i=1;i<=31;i+=2) {
    float f=float(i);
    if(f>3.0*sigma)break;
    vec2 pos=vec2(f,f+1.0)/sigma;
    vec2 weights=exp(-0.5*pos*pos);
    float pair=weights.x+weights.y;
    vec2 d=(f+weights.y/pair)*axis;
    c += (texture2D(imageMap,vUv+d).rgb+texture2D(imageMap,vUv-d).rgb)*pair;
    total+=2.0*pair;
  }
  gl_FragColor=vec4(c/total,1.0);
}`;

export const composite = `
${displayTransform}
uniform sampler2D bloomMap;
uniform float strength;
void main(){
  vec3 c=texture2D(imageMap,vUv).rgb+texture2D(bloomMap,vUv).rgb*strength;
  gl_FragColor=vec4(toDisplay(c),1.0);
}`;
