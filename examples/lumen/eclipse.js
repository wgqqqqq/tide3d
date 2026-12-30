// Far bank, lensed plasma disc and the virtual sky seen from the wave plane.
export default `
float stars(vec2 p) {
  vec2 cell=floor(p);
  float h=hash21(cell);
  vec2 off=fract(p)-.15-.7*vec2(hash21(cell+2.3),hash21(cell+4.6));
  float d=dot(off,off);
  return step(.955,h)*exp(-d*(130.+260.*h))*(.1+pow(h,180.)*1.8);
}
vec3 plasma(float v){
  return vec3(1.,.139,.017)*v+vec3(.05,.34,.31)*v*smoothstep(.85,6.,v);
}
vec3 corona(vec2 p,float t) {
  float radius=length(p);
  float r=max(radius,.02);
  vec2 u=p/r;
  vec2 w=spin(.16*t-2.*r)*u;
  float gas=mist(w*3.6+vec2(r*16.,r*12.));
  float ring=r-1.;
  float lens=abs(ring);
  float hot=pow(.25+.75*gas,2.);
  vec3 fire=plasma((.1+hot)*exp(-lens*2.6)
    +(.32+hot*7.)*exp(-lens*13.)
    + 2.6*bell((ring-.009)*94.)+10.*bell(ring*250.));
  float band=.109+.038*sin(.55*t)+.05*steer.y;
  vec2 disc=spin(.23-.30*sin(.51*t-1.95)+.22*steer.x)*p;
  float y=disc.y;
  float x=disc.x;
  float nearY=y+.06*exp(-x*x*.6);
  float farY=y*(1.-.86/(r*r+.02));
  float nearR=length(vec2(x,nearY/band));
  float farR=length(vec2(x,farY/band));
  float dr=mix(nearR,farR,smoothstep(-.06,.06,y));
  float side=1.-.7*clamp(x*.72,-1.,1.);
  float elev=1.-smoothstep(-.17,-.01,nearY);
  float visible=max(smoothstep(.996,1.06,r),elev);
  float falloff=smoothstep(1.11,1.84,dr)*exp(-1.12*max(0.,dr-1.73));
  float phi=atan(y/band,x);
  vec2 path=spin(.74*t)*vec2(sin(phi),cos(phi));
  float ray=noise2(vec2(dr*10.,path.x*9.-t));
  float stream=noise2(vec2(dr*47.,path.y*8.+t));
  float lane=pow(.25+ray*.94+stream*.36,3.);
  fire*=smoothstep(.65,1.,r);
  fire+=plasma((.31+lane)*falloff*side*3.8)*visible;
  fire+=plasma((.1*exp(-abs(y)*6.)+1.75*exp(-abs(y)*115.))*exp(-abs(x)*.34))*smoothstep(1.,1.5,r);
  fire+=plasma((.21*exp(-lens*3.)+.21*exp(-abs(y)*8.-.45*abs(x)))*smoothstep(.83,1.2,r));
  return fire;
}
vec3 skyColor(vec2 uv,float t){
  vec2 p=(uv-vec2(.046*sin(.34*t)+steer.x*.14,.282+.018*cos(t*.44)+.08*steer.y))
          /(.157+.031*sin(t*.45-1.6));
  float r=length(p);
  vec2 q=uv+vec2(t*.009,0.);
  float cloud=mist(q*vec2(3.,7.)+mist(q*3.5)*1.35);
  float dust=mist(q*vec2(3.,12.)+cloud*2.);
  float band=bell((uv.y+.2*uv.x-.37)*3.);
  vec3 col=vec3(.002,.004,.012)+vec3(.004,.047,.085)*dust*(.38+band*1.8);
  col+=vec3(.16,.075,.084)*pow(cloud*1.32,4.)*band;
  col+=(vec3(.64,.8,1.)*stars(q*155.)+stars(q*74.))*smoothstep(.045,.29,uv.y);
  col+=vec3(.35,.076,.016)*(.32+cloud)*exp(-r*.55);
  col*=smoothstep(.975,1.,r);
  col+=corona(p,t);
  col+=vec3(.18,.08,.057)*exp(-uv.y*7.);
  // Anamorphic horizon glint
  col+=vec3(.82,.29,.12)*exp(-abs(uv.y-.061)*88.-abs(uv.x)*3.);
  return col;
}

float ridge(float x,float seed) {
  float f=0.,a=.53;
  for(int j=0;j<8;j++) {
    f+=a*abs(noise2(vec2(x,seed))-.5);
    a*=.55;
    x=x*2.11+1.04;
  }
  return f;
}

vec3 bank(vec3 sky,vec2 uv,float t) {
  vec3 c=sky;
  for(int i=0;i<4;i++){
    float fi=float(i);
    float off=uv.x+(.004+.005*fi)*(t-4.)+.065*steer.x*(1.+fi);
    float x=off*(4.7-fi*.7)+fi*37.1;
    float f=ridge(x,19.2+fi);
    float scale=.065+.45*smoothstep(.06,.84,abs(off));
    float h=(.045+f*scale*1.43)-.029*fi;
    if(uv.y<h){
      float light=ridge(x+uv.y*.7+1.,fi+7.);
      float fog=exp(-fi*1.3-uv.y*5.);
      vec3 rock=vec3(.004,.009,.017)*(.22+light);
      rock+=vec3(.019,.03,.054)*light*exp(-fi*.53);
      rock+=vec3(.24,.074,.034)*fog*(.34+.9*exp(-abs(uv.x)*4.));
      rock+=vec3(.022,.025,.03)*bell((uv.y-h)*105.)*(.18+light);
      c=rock;
    }
  }
  return c;
}

void main(){
  float t=clockTime;
  vec2 p=filmPos();
  p.y+=.148+.026*sin(.32*t)+.045*steer.y;
  float water=max(0.,-p.y);
  vec2 uv=vec2(p.x,abs(p.y));
  float flash=0.;
  if(water>0.){
    // Project wind waves in world space so wavelengths fall off with depth.
    vec2 v=vec2(p.x,1.)/(water+.015);
    v.y+=t*.88;
    vec2 swell=vec2(noise2(v*vec2(2.,3.)+t*.3),noise2(v*vec2(4.,5.)-t*.4));
    vec2 a=v*vec2(1.8,6.2)+swell*1.8;
    float wave=noise2(a)+.5*noise2(2.17*a)+.27*noise2(4.5*a)-.885;
    uv+=vec2(swell.x-.5,wave*1.48)*pow(water,.77)*vec2(.25,.478);
    uv.y=abs(uv.y);
    flash=pow(smoothstep(.31,.8,wave),3.);
  }
  vec3 c=bank(skyColor(uv,t),uv,t);
  if(water>0.){
    c*=vec3(.54,.6,.7)*exp(-water*2.6);
    c+=vec3(.001,.005,.011)+vec3(.5,.21,.08)*flash*exp(-abs(p.x)*3.);
  }
  gl_FragColor=vec4(finishFilm(c),1.);
}
`;
