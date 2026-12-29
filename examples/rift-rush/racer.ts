import * as T from '@tide3d/three'
import { Paint, type P, cream, gold, dark, mint, red, pi, rng } from './ink'
import { bend, rise, gap, slope, steer, speed } from './canyon'
import { chart, type Run } from './race'
const pearl=0xd9e7e7, steel=0x68819c, coal=0x282945, ash=0x495373, rust=0x9d2124
const white=0xffffff, sky=0x37befe, lemon=0xffed60
const {cos,sin}=Math

// A chine, a bevel and a spine on each side of each longitudinal cross-section.
type Slice=[number,number,number,number,number] // z, half beam, sole, crown, offset
function shell(b:Paint,sections:Slice[],paint:number[]){
  for(const d of [-1,1]){
    let back:P[]=[]
    for(const [z,w,y,h,x] of sections){
      const a:P[]=[
        [x,y,z],[x+d*w*.78,y,z],[x+d*w,y+(h-y)*.33,z],
        [x+d*w*.95,y+(h-y)*.68,z],[x+d*w*.58,h-.015,z],[x,h,z]
      ]
      if(back.length){
        for(let k=0;k<5;k++) b.quad(back[k],a[k],a[k+1],back[k+1],paint[k])
      } else for(let k=1;k<5;k++)b.tri(a[0],a[k],a[k+1],coal)
      back=a
    }
    for(let k=1;k<5;k++)b.tri(back[0],back[k],back[k+1],paint[4])
  }
}
function fuselage(){
  const b=new Paint()
  shell(b,[[1.72,.56,-.26,.21,0],[1.08,.86,-.28,.35,0],[-.63,.82,-.29,.32,0],[-2.38,.38,-.17,.16,0],[-2.82,.14,-.06,.09,0]],
    [dark,dark,rust,red,0xff5531])
  shell(b,[[1.57,.37,.05,.32,0],[.9,.61,.12,.48,0],[-1,.56,.13,.42,0],[-2.56,.12,.05,.18,0]],
    [dark,coal,steel,pearl,white])
  shell(b,[[.86,.44,.16,.41,0],[.46,.48,.23,.69,0],[-.51,.47,.28,.77,0],[-1.14,.38,.22,.59,0],[-1.73,.23,.2,.28,0]],
    [dark,coal,0x0b1d3b,0x174775,0x44c9e2])
  for(const s of [-1,1]){
    // swept vane and the two induction pods
    b.quad([s*.51,.19,-1.76],[s*2.04,.06,.99],[s*1.95,.15,1.46],[s*.59,.13,1.02],0xff4322,red,0xf73821,rust)
    b.quad([s*1.31,.22,-.11],[s*1.92,.16,.88],[s*1.89,.17,1.17],[s*1.29,.2,.37],cream)
    b.quad([s*1.68,.22,.34],[s*2.14,.22,.77],[s*2.03,.2,1.58],[s*1.68,.12,1.1],dark)
    b.quad([s*2.06,.23,.72],[s*2.16,.22,.78],[s*2.07,.22,1.55],[s*1.99,.23,1.52],mint)
    shell(b,[[1.84,.45,-.23,.36,1.08*s],[1.35,.51,-.29,.4,1.08*s],[-.32,.39,-.24,.29,.99*s],[-1.82,.12,-.14,.19,.76*s]],
      [dark,dark,rust,red,0xff5633])
    shell(b,[[1.68,.41,.11,.4,1.08*s],[.8,.5,.04,.47,1.08*s],[-.59,.34,.14,.33,.95*s],[-1.75,.12,.05,.22,.76*s]],
      [coal,ash,steel,pearl,white])
    b.quad([s*.88,.48,.8],[s*1.1,.48,.8],[s*1.12,.41,1.68],[s*.92,.41,1.68],red)
    for(let i=0;i<4;i++){
      const z=.16+i*.145
      b.box(1.07*s,.417+i*.014,z,.36,.018,.079,dark)
    }
    // stabiliser with contrast flashes and identification bars
    const vane=(h:number,z:number):P=>[s*(1.31+.43*h),h,z]
    b.quad(vane(.16,.12),vane(1.03,1.18),vane(.97,1.65),vane(.16,1.7),red,0xff8e39,red,rust)
    const decal=(h:number,z:number):P=>[s*(1.301+.43*h),h,z]
    b.quad(decal(.65,.74),decal(.83,.96),decal(.79,1.66),decal(.61,1.67),white)
    b.quad(decal(.4,.65),decal(.52,.79),decal(.49,1.67),decal(.37,1.67),coal)
    b.quad(vane(.16,1.73),vane(.97,1.68),[1.62*s,.97,1.68],[1.31*s,.16,1.73],0xaf2029)
    const x=s*1.08
    b.ring(x,.025,1.86,.375,0,dark,10)
    b.ring(x,.025,1.88,.32,.276,steel,10)
    b.ring(x,.025,1.9,.265,.198,sky,10)
    b.ring(x,.025,1.92,.214,.14,mint,10)
    b.ring(x,.025,1.94,.157,0,white,10)
    b.box(s*.54,.01,1.69,.19,.37,.23,ash,dark)
    b.box(s*.5,.08,1.83,.14,.07,.08,red)
    b.box(s*.42,.21,1.76,.31,.04,.09,red)
    b.box(s*.42,.21,1.81,.28,.017,.02,cream)
    b.box(s*.52,-.19,1.77,.045,.28,.22,steel,coal,dark)
    b.box(s*.45,.39,1.27,.084,.37,.13,dark)
  }
  // raised rear aerofoil
  b.box(0,.59,1.29,1.44,.06,.28,dark,red,ash)
  b.box(0,.64,1.36,1.43,.05,.11,0xff5527,red)
  b.box(0,.676,1.33,.25,.01,.18,white)
  b.box(0,0,1.753,.64,.28,.06,ash,dark)
  b.box(0,.06,1.8,.54,.055,.025,red)
  for(let i=-3;i<=3;i++) b.box(i*.112,-.185,1.76,.034,.18,.22,steel,ash,dark)
  return b.mesh()
}
function jet(){
  const b=new Paint()
  for(const x of [-1.08,1.08]){
    for(let i=0;i<10;i++){
      const a=pi*i/5,c=pi*(i+1)/5
      b.tri([x+.175*cos(a),.025+.175*sin(a),1.945],[x+.175*cos(c),.025+.175*sin(c),1.945],
        [x,.025,3.47],i%2?mint:white,white,sky)
    }
    for(let i=-1;i<=1;i++){
      const u=x+i*.073
      b.tri([u-.013,.03,2.44],[u+.013,.03,2.44],[u,.13*i,4.25+i*.52],mint,mint,sky)
    }
  }
  const m=b.mesh()
  m.material.transparent=true; m.material.depthWrite=false; m.material.opacity=.67
  m.material.blending=T.AdditiveBlending
  return m
}
function outline(){
  const b=new Paint()
  for(const z of [-.6,.25,1.3]){
    for(let i=0;i<8;i++){
      const a=i*pi/4
      b.ring(0,0,z,2.45,2.41,mint,9,a+.12,a+.65)
    }
  }
  b.ring(0,0,.4,2.49,2.47,white)
  return b.mesh()
}
function collectible(){
  const b=new Paint()
  b.ring(0,0,-.025,1.18,.9,0xf4850e,12)
  b.ring(0,0,.065,1.15,.94,lemon,12)
  b.ring(0,0,.08,1.14,1.08,cream,12)
  for(let i=0;i<6;i++){
    const p=(j:number):P=>[.56*cos(j*pi/3),0,.56*sin(j*pi/3)]
    b.tri(p(i),p(i+1),[0,.83,0],[white,lemon,gold][i%3])
    b.tri(p(i),p(i+1),[0,-.83,0],[gold,0xff8b10,lemon][i%3])
  }
  for(const s of [-1,1]){
    b.tri([1.58*s,0,0],[1.23*s,.19,0],[1.23*s,-.19,0],white)
    b.tri([0,1.57*s,0],[.19,1.23*s,0],[-.19,1.23*s,0],lemon)
  }
  return b.mesh()
}
function danger(kind:string){
  const b=new Paint()
  b.quad([-1.88,.027,-.58],[1.91,.027,-.58],[1.51,.027,1.11],[-2.1,.027,1.11],0x101529)
  if(kind==='X'){
    b.box(0,.84,0,3.84,1.65,1,red,0xc8182b,dark)
    b.box(0,.87,.53,3.73,1.19,.07,dark)
    for(let i=-2;i<3;i++){
      const x=i*.65
      b.quad([x-.43,.3,.61],[x-.1,.3,.61],[x+.43,1.43,.61],[x+.1,1.43,.61],0xff351e)
    }
    for(const s of [-1,1])b.box(s*1.54,1.67,.25,.57,.18,.5,white,cream)
    b.box(0,1.57,.56,3.75,.075,.07,white)
  } else {
    for(const s of [-1,1]){
      b.box(s*1.82,1.35,0,.32,2.7,.5,white,0x74165d,dark)
      b.box(s*1.82,2.63,0,.39,.22,.55,white,0xff31a2)
    }
    for(const y of [.38,1,1.62,2.24]){
      b.box(0,y,.04,3.71,.19,.14,0xff2590)
      b.box(0,y,.14,3.71,.066,.03,0xffecf8)
    }
  }
  // Three coloured runway arrows lead up to a solid hazard.
  for(const s of [-1,1]) for(const z of [1,2.3,3.6]){
    b.quad([0,.04,z],[s*1.44,.04,z+.55],[s*1.44,.04,z+.95],[0,.04,z+.4],kind==='X'?red:0xff29b7)
  }
  return b.mesh()
}
// Short sheets of entrained sand streak towards the player on both verges.
function slipstream(scene:T.Scene) {
  const r=rng(239813)
  const sets=Array.from({length:5},()=>{
    const b=new Paint()
    for(const s of [-1,1])for(let i=0;i<6;i++){
      const x=s*(5.6+r()*5), y=.25+r()**2*6, z=-r()*7
      const len=1.4+r()*3
      b.tri([x,y,z],[x+s*.04,y+.023,z],[x,y,z-len],i%2?white:mint)
    }
    const m=b.mesh()
    m.material.transparent=true; m.material.opacity=.39; m.material.depthWrite=false
    scene.add(m)
    return m
  })
  return (d:number)=>{
    for(let i=0;i<sets.length;i++){
      const m=sets[i], ahead=21-(d*1.77+i*6)%30
      m.visible=d>1
      m.position.set(bend(d+ahead),rise(d+ahead),-d-ahead)
      m.rotation.y=-Math.atan(steer(d+ahead))
    }
  }
}
export function racing(scene:T.Scene,camera:T.PerspectiveCamera){
  const wind=slipstream(scene)
  const body=new T.Group(),shadow=new Paint()
  const jetStream=jet(), shield=outline()
  body.add(fuselage(),jetStream,shield)
  for(let i=0;i<24;i++){
    const p=(a:number):P=>[2.2*cos(a*pi/12),.076,2.45*sin(a*pi/12)]
    shadow.tri(p(i),p(i+1),[0,.076,0],0x080b19)
  }
  const shade=shadow.mesh()
  shade.material.transparent=true; shade.material.opacity=.5; shade.material.depthWrite=false
  scene.add(body,shade)
  const cell=collectible(),wall=danger('X'),wire=danger('!')
  const gates=chart.map(([at,row])=>{
    const d=at*speed,gate=new T.Group()
    gate.position.set(bend(d),rise(d),-d)
    gate.rotation.x=Math.atan(slope(d))
    const jewels:T.Mesh[]=[]
    for(let i=0;i<3;i++){
      const x=(i-1)*gap,k=row[i]
      if(k==='o'||k==='*'){
        const o=cell.clone(); jewels.push(o); o.position.set(x,1.54,k==='*'?1.1:0); gate.add(o)
      }
      if(k!=='o' && k!=='.'){
        const ob=(k==='X'?wall:wire).clone()
        ob.position.x=x; gate.add(ob)
      }
    }
    scene.add(gate)
    return {at,gate,jewels}
  })
  const burst=new T.Group(),rand=rng(76345)
  const sparks=new Paint()
  for(let i=0;i<40;i++){
    const a=pi*2*rand(),x=cos(a),y=sin(a),z=rand()*2-1
    sparks.tri([.7*x,.7*y,z],[.78*x+.045,.78*y+.04,z],[x,y,z],white,lemon,white)
  }
  const particles=sparks.mesh(); burst.add(particles); scene.add(burst)
  return (s:Run)=>{
    const t=s.tick,d=t*speed,X=bend(d),Y=rise(d),a=steer(d),h=slope(d)
    wind(d)
    const drift=(s.lane-s.from)*sin(pi*s.turn/17),age=t-s.effectAt
    const hit=(s.effect==='crash'||s.effect==='burn') && age<26?1-age/26:0
    body.position.set(X+s.x*gap,Y+.82+.05*sin(t*.104)+.17*sin(t*2)*hit,-d)
    body.rotation.set(Math.atan(h),-Math.atan(a)-drift*.19,-.34*drift+hit*.19*sin(t*2),'YXZ')
    shade.position.set(X+s.x*gap,Y,-d)
    shade.rotation.set(Math.atan(h),-Math.atan(a),0,'YXZ')
    const pulse=.92+.105*sin(t*1.53)
    jetStream.scale.z=pulse; jetStream.position.z=1.94*(1-pulse)
    shield.visible=s.shield>0; shield.rotation.z=t*.037
    burst.visible=age<28
    if(burst.visible){
      burst.position.copy(body.position)
      burst.scale.setScalar(1+age*.148);burst.rotation.z=t*.04
      particles.material.color.setHex(hit?red:s.effect==='sun'||s.effect==='steal'?gold:mint)
    }
    for(const {at,gate,jewels} of gates){
      gate.visible=at>t && at-t<422
      if(!gate.visible)continue
      for(const obj of jewels){
        obj.rotation.set(0,.54*sin(t*.056),t*.027)
        obj.position.y=1.63+sin(t*.077)*.16
      }
    }
    // The launch framing glides into the follow camera in the first second.
    const ready=Math.max(0,1-t/59)**2
    const cx=X+s.x*gap*.55-a*8-.81*ready+hit*.17*sin(4*t)
    camera.position.set(cx,Y+4.95-1.51*ready-8*h+hit*.1*cos(t*2),-d+9.2-2.3*ready)
    camera.rotation.set(-.195+Math.atan(h)+.028*ready,
      -Math.atan(a)+.185*ready-.028*s.x,.012*sin(.018*d)-.024*drift+hit*.044*cos(t*2),'YXZ')
  }
}
