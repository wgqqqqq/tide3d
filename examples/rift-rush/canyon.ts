import * as T from '@tide3d/three'
import { Paint, type P, pi, mint, red, dark, cream, gold, rng } from './ink'
export const speed=.36, gap=4.25
const {sin,cos}=Math
export const bend=(d:number)=>12*sin(.019*d)+5*sin(.031*d-.85)
export const rise=(d:number)=>3*sin(.028*d+.3)-1.25*sin(.048*d)
export const slope=(d:number)=>.084*cos(.028*d+.3)-.06*cos(.048*d)
export const steer=(d:number)=>.228*cos(.019*d)+.155*cos(.031*d-.85)
export const haze=[0xffcca0,0x9dd7ea,0xff9b80]
export const strips=[0x4cffff,0xfadc6b,0xff83a8]
function sky(zone:number){
  const b=new Paint(),rand=rng(712+zone)
  const colors=[
    [0x154271,0x269fcc,0x99e8e1,0xffffd6,0xffbc65,0xff8960,0xef7356,0xac5867],
    [0x101542,0x254795,0x6986e3,0xcafffa,0xa8eafa,0x7896cf,0x6a81ce,0x5f6595],
    [0x170f3e,0x552474,0xcb4870,0xfffa9b,0xff995e,0xff5f59,0xca4578,0x913e74]
  ][zone]
  function stripe(y:number,t:number,a:number,c:number){
    b.quad([-600,y,-310],[600,y,-310],[600,t,-310],[-600,t,-310],a,a,c,c)
  }
  stripe(430,128,colors[0],colors[0]);stripe(128,65,colors[0],colors[1])
  stripe(65,12,colors[1],colors[2]);stripe(12,-6,colors[2],haze[zone])
  stripe(-6,-350,haze[zone],colors[5])
  const sx=105-zone*87,sy=44
  b.ring(sx,sy,-280,38,0,colors[3],96)
  if(zone===2){
    b.ring(sx,sy,-279.8,35.2,0,0x421540,96)
    const sparks=rng(978)
    for(let i=0;i<240;i++){
      const x=sparks()*524-262, y=sparks()*113+28
      if((x-sx)**2+(y-sy)**2<1500)continue
      const h=.1+sparks()*.5
      b.quad([x-h,y,-281],[x,y+h,-281],[x+h,y,-281],[x,y-h,-281],cream)
    }
  }
  for(const r of [42,55,56.5,92]) b.ring(sx,sy,-280,r+.35,r,colors[3],144)
  for(let i=0;i<72;i++){
    const a=i*pi/36,r=i%6===0?52:49
    b.quad([sx+48*cos(a),sy+48*sin(a),-280],[sx+r*cos(a),sy+r*sin(a),-280],
      [sx+r*cos(a+.008),sy+r*sin(a+.008),-280],[sx+48*cos(a+.008),sy+48*sin(a+.008),-280],colors[3])
  }
  // Broad torn sheets of cloud, lit along their upper edges.
  for(let i=0;i<38;i++){
    const x=rand()*640-320,y=rand()**2*92+4,w=10+rand()*60,h=rand()*4+.2
    if((x-sx)**2+(y-sy)**2<1200) continue
    const a:P=[x-w,y,-252],c:P=[x+w*.5,y+h,-252]
    b.tri(a,c,[x+w*.24,y-h*.23,-252],colors[3],colors[2],colors[3])
    b.tri([x-w*.25,y+h*.45,-252],[x+w,y+h*.35,-252],[x+w*.15,y+h*1.25,-252],colors[3])
  }
  for(let k=0;k<2;k++){
    const z=-236+k*18
    for(let x=-378;x<=378;){
      const w=10+rand()*28,h=(5+rand()*36)*Math.min(1,Math.abs(x)/72)
      b.quad([x-w,-60,z],[x+w,-60,z],[x+w*.27,h,z],[x-w*.09,h*.96,z],haze[zone],haze[zone],colors[6+k],colors[6+k])
      b.tri([x-w*.09,h*.96,z+.1],[x+w*.19,h*.99,z+.1],[x-w*.85,-30,z+.1],colors[4],colors[6+k],haze[zone])
      x+=w*.61
    }
  }
  return b.mesh(false)
}
const rockPalette=[
  [0xffc171,0xf5743b,0xbc3d30,0x742d43,0x492749,0x291e41],
  [0xf0fffb,0x8bedf1,0x3ea4cf,0x325389,0x2e306a,0x191845],
  [0xffbb5d,0xf54443,0xb32042,0x62204b,0x381759,0x141335]
]
function outcrop(b:Paint,zone:number,x:number,y:number,z:number,R:number,rand:()=>number){
  const palette=rockPalette[zone]
  const n=8, off=rand()*2
  const footing=Array.from({length:n},(_,i)=> {
    const a=off+2*pi*i/n,r=R*(.73+.45*rand())
    return [r*cos(a),r*sin(a)]
  })
  function point(i:number,w:number,h:number):P{
    const [u,v]=footing[i%n]
    const depth=z+w*v,center=bend(-depth)
    const bank=Math.sign(x-bend(-z))
    return [center+bank*Math.max(10.9,bank*(x+w*u-center)),y+h+u*.12,depth]
  }
  const levels=[[0,.84],[-.85,1],[-.99,1.01],[-3,1],[-3.3,.96],[-7,.89],[-8,1.12],[-9,1.11],[-15,1.17],[-60,1.78]]
  for(let i=0;i<n;i++){
    const angle=off+(i+.5)*2*pi/n
    const light=Math.round(2-1.45*cos(angle+1))
    b.tri([x,y,z],point(i,.84,0),point(i+1,.84,0),palette[0])
    for(let j=1;j<levels.length;j++){
      const [h,w]=levels[j],[H,W]=levels[j-1]
      const k=Math.max(0,Math.min(5,light+[-1,-1,1,0,1,0,-1,0,1,2][j]))
      const c=palette[k], f=palette[Math.min(5,k+1)]
      b.quad(point(i,W,H),point(i+1,W,H),point(i+1,w,h),point(i,w,h),c,c,j>7?f:c,j>4?f:c)
    }
  }
}
function blade(b:Paint,x:number,h:number,z:number,a:number){
  const v=(u:number,w:number):P=>[x+u*cos(a)-w*sin(a),h+u*sin(a)+w*cos(a),z]
  b.quad(v(0,-.2),v(0,.23),v(2.5,.66),v(10,.4),0xa8bfd6,cream,cream,cream)
  b.quad(v(10,.4),v(8,.28),v(8,.5),v(10,.64),red)
}
function crystal(b:Paint,x:number,y:number,z:number,h:number,tilt:number){
  const p=(i:number):P=>[x+cos(i*pi/3)*h*.19,y,z+sin(i*pi/3)*h*.17]
  for(let i=0;i<6;i++){
    const color=[0x3cd2f5,0x5783d7,0x32549b,0x78e8d6,0x8bfff4,0xc1fdff][i]
    b.tri(p(i),p(i+1),[x+tilt*h,y+h,z],color,color,0xf2ffff)
    b.tri(p(i),p(i+1),[x-tilt*h,y-h*.62,z],color,color,0x26335e)
  }
}
function gantry(b:Paint,z:number){
  for(const side of [-1,1]){
    const post=(x:number,y:number):P=>[x*side,y,z]
    b.quad(post(8,0),post(9,0),post(15,14),post(14,14),dark,0x6a3572,dark,dark)
    b.quad(post(8.2,.5),post(8.32,.5),post(14.12,14),post(14,14),0xffac63)
    b.quad(post(14,14),post(15,14),post(2,10.4),post(2,10),dark)
    b.quad(post(14,14),post(14,13.7),post(2,9.7),post(2,10),0xff6d8f)
  }
}
function viaduct(index:number){
  const rand=rng(17931+index*977)
  const start=index*72,zone=Math.max(0,Math.min(2,Math.floor(index/6)))
  const line=strips[zone], shell=rockPalette[zone], b=new Paint()
  const turbines:T.Mesh[]=[]
  for(const s of [-1,1]){
    for(let i=0;i<6;i++){
      const dist=start+rand()*72
      const x=bend(dist)+s*(i<2?18+rand()*10:37+rand()*37)
      const h=rand()*(i<2?18:38)-6
      outcrop(b,zone,x,h,-dist, i<2?4+rand()*5:9+rand()*9,rand)
      if(zone===1 && i<4){
        crystal(b,x,h,-dist,11+i*2,s*.22)
        crystal(b,x+s*3,h,-dist+4,9+i*2,s*.58)
        crystal(b,x-s*3,h,-dist-2,9+i,.04)
      } else if(i===3 || (i===0 && (index+s)%3===0)){
        b.box(x,h+5,-dist,1,18,1,cream,0xa5acc0,dark)
        const rotor=new Paint()
        for(let j=0;j<3;j++)blade(rotor,0,0,0,j*2*pi/3+dist)
        rotor.ring(0,0,.1,.88,0,cream,10)
        rotor.ring(0,0,.2,.6,0,red,10)
        const m=rotor.mesh()
        m.position.set(x,h+14,-dist+1)
        turbines.push(m)
      }
    }
  }
  const road=new Paint(([x,y,z])=>[bend(start-z)+x,rise(start-z)+y,z-start])
  for(let i=0;i<24;i++){
    const z=-i*3
    const pavement=(a:number,e:number,c:number,v=c,h=.001,z1=z,z2=z-3)=>{
      road.quad([a,h,z1],[e,h,z1],[e,h,z2],[a,h,z2],c,v,v,c)
    }
    // The metallic lane centres catch the strip of sunset ahead.
    const shade=i%2?0x354065:0x343f62
    for(const s of [-1,1]){
      pavement(0,s*2.09,0x465679,shade)
      pavement(s*2.09,s*2.17,0x15192e)
      pavement(s*2.17,s*4,shade,0x404d71)
      pavement(s*4,s*6.32,0x404d71,0x242942)
      pavement(s*6.32,s*6.72,dark)
      pavement(s*6.49,s*6.57,cream,cream,.015)
      pavement(s*6.72,s*7.38,i%4<2?red:cream)
      pavement(s*7.38,s*8,0x2b3051)
      if(i%3===0) pavement(s*2.045,s*2.215,cream,cream,.024)
      for(const a of [1.62,2.61,5.73]){
        pavement(s*a,s*(a+.025),0x313750,0x313750,.018)
      }
      if(i%2===0){
        for(const g of [0,1]) {
          const a=5.93+g*.205
          pavement(s*a,s*(a+.075),0x8490aa,0x8490aa,.02,z-.2,z-.68)
        }
      }
      const x=s*7.8
      road.quad([x,-.67,z],[x,.48,z],[x,.48,z-3],[x,-.67,z-3],0x1c2336)
      const lip=x-s*.015
      road.quad([lip,.26,z],[lip,.41,z],[lip,.41,z-3],[lip,.26,z-3],line)
      road.quad([x,.49,z],[x+s*.51,.49,z],[x+s*.51,.49,z-3],[x,.49,z-3],0x859fb0)
      if(i%4===0){
        road.box(s*7.89,.45,z,.55,1.57,.48,cream,0x161b3c,0x404677)
        road.box(s*7.89,1.07,z,.61,.15,.51,line)
      }
      if(i%8===3){
        const x=s*8.25
        road.box(x,1.8,z,.14,5.8,.14,cream,dark)
        road.quad([x,4.7,z],[x+s*1.3,4.5,z],[x+s*.99,1.7,z],[x,2.3,z],red)
        const u=x+s*1.22
        road.quad([x,4.4,z+.02],[u,4.01,z+.02],[u-s*.04,3.67,z+.02],[x,4.03,z+.02],cream)
      }
    }
    if(i%4===1)pavement(-6.3,6.3,0x242741,0x242741,.014,z,z-.065)
  }
  // Ceremonial rings, with metal backs, luminous inner lip and calibration marks.
  const z=-34
  if(zone===2)for(const arch of [-7,-20,-48,-61])gantry(road,arch)
  for(let i=0;i<7;i++){
    const x=-7+i*2, y=.034
    const depth=(v:number)=>z+(8-v)*.33
    road.quad([x,y,depth(x)],[x+2,y,depth(x+2)],[x+2,y,depth(x+2)-1.3],[x,y,depth(x)-1.3],0x262e50)
  }
  road.ring(0,0,z-.4,10.9,8.8,dark,48,0,pi)
  road.ring(0,0,z,11,9,0x222442,48,0,pi)
  road.ring(0,0,z+.02,9.43,9.14,line,48,0,pi)
  road.ring(0,0,z+.03,10.8,10.58,shell[1],48,0,pi)
  for(let i=0;i<24;i++) {
    const a=i*pi/24
    road.ring(0,0,z+.04,i%4===0?10.8:10.32,9.68,i%4===0?cream:0x5b6b8b,3,a,a+.066)
  }
  for(const s of [-1,1]){
    road.box(8.73*s,1.7,z,1.3,5,2,0x2c2b4e,0x433962,dark)
    road.box(8.73*s,2.6,z+1.04,.7,2.6,.1,line)
  }
  if(index===17){
    for(let i=-12;i<12;i++)for(let j=0;j<3;j++)
      road.box((i+.5)*.6,.04,-71.55+j*.6,.6,.05,.6,(i+j)%2===0?cream:dark)
    road.box(0,6,-72,18,.8,.4,gold)
  }
  const group=new T.Group()
  group.add(b.mesh(),road.mesh(),...turbines)
  return {group,turbines,start}
}
export function landscape(scene:T.Scene){
  const skies=[0,1,2].map(sky)
  const blocks=Array.from({length:21},(_,i)=>viaduct(i-1))
  scene.add(...skies)
  for(const {group} of blocks) scene.add(group)
  const fog=new T.FogExp2(haze[0],.0094)
  scene.fog=fog
  scene.background=new T.Color(haze[0])
  return (d:number,k:number,camera:T.PerspectiveCamera)=>{
    for(let i=0;i<3;i++){
      const sky=skies[i]
      sky.visible=k===i
      if(sky.visible) sky.position.copy(camera.position)
    }
    fog.color.setHex(haze[k])
    for(const {group,start,turbines} of blocks){
      group.visible=start>d-100 && start<d+197
      if(group.visible) for(const m of turbines)m.rotation.z=d*.025
    }
  }
}
