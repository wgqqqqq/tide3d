// A moving camera looks down a spline of staggered induction gates.
// Intersect the gate planes from near to far, then shade the inner wall.
export default `
const float tau=6.28318530718;
vec2 rail(float z){
  return vec2(3.*sin(z*.168)+2.*cos(z*.091),1.54*cos(z*.211)+1.8*sin(z*.115));
}
float repeatCell(float x){return abs(fract(x+.5)-.5);}
float arc(float x,float width){
  float d=abs(x);
  return .74*bell(d/width)+.24*exp(-d/(width*4.))+.052*exp(-d/(width*13.));
}
float polygon(vec2 p,float a){
  float sector=tau/8.;
  return length(p)*cos(mod(a+.5*sector,sector)-.5*sector);
}
vec3 tunnel(vec2 uv,float t){
  float z0=t*4.35+.043*t*t*t;
  float roll=.62*sin(t*1.66)+t*.61+steer.x*1.38;
  vec2 camera=rail(z0);
  vec2 origin=camera+.38*vec2(cos(t*2.7),sin(t*2.32))+steer*.38;
  vec2 heading=(rail(z0+4.)-camera)*.22;
  vec2 ray=spin(roll)*uv*(1.55+.28*cos(t*1.5))+heading;
  vec3 ice=vec3(.010,.72,1.28);
  vec3 laser=vec3(1.2,.007,.27);
  vec3 uvLight=vec3(.13,.005,.85);
  vec3 c=vec3(0.);
  float stepZ=1.38;
  float base=floor(z0/stepZ)+1.;
  float prevR=0.;
  vec2 prev=vec2(0.);
  for(int i=-1;i<22;i++){
    float id=base+float(i);
    float z=id*stepZ;
    float dz=z-z0;
    float angle=.37*sin(z*.33)+.36*t+.116*z;
    vec2 p=spin(angle)*(origin+ray*dz-rail(z));
    float a=atan(p.y,p.x);
    float r=polygon(p,a);
    float u=a/tau+.5;
    float big=1.-step(.5,mod(id,5.));
    if(i<0){ prev=p;prevR=r;continue; }
    float opening=1.76-.29*big;
    vec3 glow=mix(ice,laser,smoothstep(-.16,.16,cos(a*2.+id*.36)));
    glow=mix(glow,uvLight,.29+.25*sin(id*.89));
    float fog=exp(-dz*.091);
    float lit=1.-smoothstep(.39,.46,repeatCell(u*8.+.5));
    float diag=repeatCell(u*32.+.5);
    float seam=step(.17,diag);
    float line=arc(r-opening,.013+.005*big);
    if(r>2.04){
      // Interpolate the slice crossing for continuous axial panel detail.
      float ratio=clamp((2.04-prevR)/(r-prevR),0.,1.);
      vec2 v=mix(prev,p,ratio);
      float s=atan(v.y,v.x)/tau+.5;
      float depth=id-1.+ratio;
      float k=repeatCell(s*8.);
      float wire=repeatCell(k*3.);
      vec3 metal=mix(vec3(.007,.011,.031),vec3(.032,.053,.12),pow(abs(cos(k*5.)),5.));
      metal*=.1+noise2(vec2(170.*s,depth*2.));
      metal*=.35+.65*smoothstep(.01,.08,wire);
      vec3 stripe=mix(laser,ice,step(.5,fract(s*4.+.25)));
      c+=fog*(metal+stripe*(arc(k-.32,.006)*2.65+arc(k-.13,.003)*.54+arc(k-.35,.0015)*.3));
      c+=glow*exp(-1.3*ratio)*fog*.15;
      break;
    }
    c+=glow*line*(.65+.85*big)*(.19+.81*lit)*fog;
    if(r>opening){
      float h=r-opening;
      vec3 shell=vec3(.006,.009,.019);
      shell+=vec3(.026,.035,.061)*seam*(.32+.68*cos(h*32.));
      shell*=.4+.6*noise2(vec2(156.*u,2.1*id));
      shell+=glow*(arc(h-.034,.004)*3.6+arc(h-.068,.002)*.7)*lit;
      shell+=vec3(.57,.75,1.)*arc(h-.039,.009)*lit;
      shell+=glow*arc(h-.19,.008)*seam*big*3.;
      shell+=ice*.9*big*arc(h-.36,.025)*step(.34,repeatCell(u*120.));
      shell+=glow*.1*exp(-h*13.);
      shell*=.45+.55*smoothstep(.0,.025,repeatCell(u*64.));
      shell+=glow*.22*step(.73,hash21(vec2(floor(u*192.),id)))*arc(h-.224,.005);
      shell+=ice*arc(h-.105,.009)*step(.451,repeatCell(8.*u))*2.;
      c+=fog*shell;
      break;
    }
    prevR=r;
    prev=p;
  }
  // Speed lines streaming past the lens.
  vec2 q=uv*spin(-roll*.55);
  float len=length(q);
  float phi=atan(q.y,q.x)/tau;
  for(int j=0;j<2;j++){
    float strand=phi*(320.+196.*float(j));
    float seed=hash21(vec2(floor(strand),float(j)));
    float ph=fract(seed*30.+.88*t);
    float pos=.29+ph*ph*.94;
    float trail=bell((len-pos)/(.028+ph*.19))*bell(repeatCell(strand+.5)*9.);
    c+=mix(laser,ice,seed)*trail*smoothstep(.78,.97,seed)*smoothstep(.0,.3,ph)*.9;
  }
  vec2 focus=spin(-roll)*((rail(z0+9.)-origin)/9.-heading)/1.75;
  vec2 b=uv-focus;
  c+=uvLight*(.005+.092*bell(length(b)*3.));
  c+=ice*(.058*bell(length(b)*4.)+.11*bell(b.y*99.)*exp(-abs(b.x)*3.));
  return c;
}
void main(){
  vec2 uv=filmPos();
  vec3 c=tunnel(uv,clockTime);
  gl_FragColor=vec4(finishFilm(c),1.);
}
`;
