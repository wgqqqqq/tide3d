import * as T from 'three'
import {clamp, type State} from './model'
type Parent=T.Object3D
type Paint=number|T.Material
const v=(x:number,y:number,z:number)=>new T.Vector3(x,y,z)
const pi=Math.PI, tau=2*pi
let seed=1321
function rnd(){
  seed=seed*16807%2147483647
  return seed/2147483647
}
const ink=0x182839, blue=0x334f65, snow=0xe0f7fe, gold=0xf79832, orange=0xe44815
const light=(color:number)=>new T.MeshBasicMaterial({color})
const aqua=light(0x75ffec), amber=light(0xffcb66), white=light(0xf2ffff)
const paints=new Map<number,T.MeshPhongMaterial>()
const cube=new T.BoxGeometry(),ball=new T.SphereGeometry(1,18,12),rock=new T.DodecahedronGeometry()
const cylinders=new Map<string,T.CylinderGeometry>()
function mesh(p:Parent,geo:T.BufferGeometry,c:Paint,x:number,y:number,z:number){
  if(typeof c==='number'&&!paints.has(c))paints.set(c,new T.MeshPhongMaterial({color:c,shininess:12}))
  const o=new T.Mesh(geo,typeof c==='number'?paints.get(c)!:c)
  o.position.set(x,y,z)
  p.add(o)
  return o
}
function box(p:Parent,c:Paint,x:number,y:number,z:number,w:number,h:number,d:number){
  const m=mesh(p,cube,c,x,y,z)
  m.scale.set(w,h,d)
  return m
}
function oval(p:Parent,c:Paint,x:number,y:number,z:number,w:number,h=w,d=w){
  const m=mesh(p,ball,c,x,y,z)
  m.scale.set(w,h,d)
  return m
}
function cyl(p:Parent,c:Paint,x:number,y:number,z:number,r:number,h:number,top=1,sides=16){
  const key=top+'/'+sides
  if(!cylinders.has(key))cylinders.set(key,new T.CylinderGeometry(top,1,1,sides))
  const m=mesh(p,cylinders.get(key)!,c,x,y,z)
  m.scale.set(r,h,r)
  return m
}
function beam(p:Parent,c:Paint,a:T.Vector3,b:T.Vector3,r:number){
  const mid=a.clone().lerp(b,.5)
  const m=cyl(p,c,mid.x,mid.y,mid.z,r,a.distanceTo(b),1,7)
  m.quaternion.setFromUnitVectors(v(0,1,0),b.clone().sub(a).normalize())
  return m
}
function group(p:Parent,x=0,y=0,z=0){
  const g=new T.Group()
  p.add(g)
  g.position.set(x,y,z)
  return g
}
function paint(w:number,h:number,f:(ctx:CanvasRenderingContext2D)=>void){
  const c=document.createElement('canvas')
  c.width=w;c.height=h
  f(c.getContext('2d')!)
  const tex=new T.CanvasTexture(c)
  tex.colorSpace=T.SRGBColorSpace
  return tex
}
const haze=paint(128,128,c=>{
  const g=c.createRadialGradient(64,64,0,64,64,64)
  g.addColorStop(0,'white')
  g.addColorStop(.13,'#ffffffac')
  g.addColorStop(.45,'#ffffff42')
  g.addColorStop(1,'#ffffff00')
  c.fillStyle=g
  c.fillRect(0,0,128,128)
})
function glow(p:Parent,color:number,x:number,y:number,z:number,size:number,k=.7){
  const m=new T.Sprite(new T.SpriteMaterial({map:haze,color,opacity:k,blending:T.AdditiveBlending,depthWrite:false}))
  m.position.set(x,y,z)
  m.scale.set(size,size,1)
  p.add(m)
  return m
}
function pool(p:Parent,x:number,z:number,w:number,d:number,c=0x04152c,opacity=.88){
  const m=mesh(p,new T.PlaneGeometry(w,d),new T.MeshBasicMaterial({map:haze,color:c,transparent:true,opacity,depthWrite:false}),x,.023,z)
  m.rotation.x=-pi/2
  return m
}
// Combine the repeated parts of rigid props without baking animated joints.
function batch(g:Parent){
  const groups=new Map<string,T.Mesh[]>()
  for(const m of g.children)if(m instanceof T.Mesh&&!m.material.transparent&&m.geometry!==undefined){
    const key=m.geometry.id+'/'+m.material.id
    if(!groups.has(key))groups.set(key,[])
    groups.get(key)!.push(m)
  }
  for(const parts of groups.values())if(parts.length>=3){
    const m=new T.InstancedMesh(parts[0].geometry,parts[0].material,parts.length)
    parts.forEach((part,i)=>{
      part.updateMatrix()
      m.setMatrixAt(i,part.matrix)
      g.remove(part)
    })
    g.add(m)
  }
}
function heavens(scene:T.Scene){
  const tex=paint(3072,1536,c=>{
    const bg=c.createLinearGradient(0,245,0,960)
    for(const [s,color] of [[0,'#06122f'],[.32,'#0e244d'],[.56,'#213f71'],[.72,'#586ea2'],[1,'#8aafd1']] as const)bg.addColorStop(s,color)
    c.fillStyle=bg
    c.fillRect(0,0,3072,1536)
    for(let i=0;i<1300;i++){
      c.fillStyle='rgba(208,238,255,'+(.22+rnd()*.7)+')'
      c.beginPath()
      c.arc(rnd()*3072,rnd()*740,.3+rnd()*1.8,0,tau)
      c.fill()
    }
    c.globalCompositeOperation='lighter'
    for(let k=0;k<3;k++)for(let x=0;x<3072;x++){
      const y=556+Math.sin(x*.004+k*2)*96+Math.cos(x*.011)*32+Math.sin(x*.024+1)*7+k*35
      const h=(100+70*rnd()+55*Math.sin(.008*x+k))
      const a=.33+.22*Math.cos(.021*x)+.13*rnd()
      const color=k===2?'118,60,174':'21,226,137'
      const grad=c.createLinearGradient(x,y-h,x,y+32)
      for(const [s,o] of [[0,0],[.58,.45],[.78,.94],[.86,.53],[1,0]])grad.addColorStop(s,'rgba('+color+','+a*o+')')
      c.fillStyle=grad
      c.fillRect(x,y-h,1,h+32)
    }
    c.beginPath()
    c.fillStyle='#dffaff'
    c.shadowColor='#aadfff';c.shadowBlur=48
    c.arc(1908,642,36,0,tau)
    c.fill()
  })
  return mesh(scene,new T.PlaneGeometry(188,94),new T.MeshBasicMaterial({map:tex,fog:false}),0,7,-90)
}
function landscape(scene:T.Scene){
  const p=group(scene)
  const floor=new T.PlaneGeometry(140,140,100,100)
  const a=floor.attributes.position,colors=[]
  for(let i=0;i<a.count;i++){
    const x=a.getX(i),z=a.getY(i),r=Math.hypot(x,z)
    const h=rnd()*.75+Math.sin(x*.34)+.4*Math.sin(z*.53+x*.11)
    a.setZ(i,(h+1)*clamp((r-16)/10,0,1))
    const factor=clamp((h+1)/4,0,1)
    const tint=new T.Color(0x7195bb).lerp(new T.Color(0xb9d6eb),factor)
    colors.push(tint.r,tint.g,tint.b)
  }
  floor.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  floor.computeVertexNormals()
  mesh(p,floor,new T.MeshLambertMaterial({vertexColors:true,flatShading:true}),0,0,0).rotation.x=-pi/2
  for(let i=0;i<65;i++){
    const x=rnd()*124-62,z=-26-rnd()*33,h=rnd()*5.2+3.8+Math.abs(x)*.09
    const m=cyl(p,[0x54709b,0x335079,0x617fa9][i%3],x,h*.3,z,h*1.14,h*1.35,.04,6)
    m.rotation.z=(rnd()-.5)*.8
    m.rotation.y=rnd()*tau
    const top=cyl(p,0xbdd5ed,x-Math.sin(m.rotation.z)*h*.42,h*.72,z,h*.46,h*.52,.05,6)
    top.rotation.copy(m.rotation)
  }
  for(let i=0;i<235;i++){
    const angle=rnd()*tau,r=16+rnd()*18,x=Math.sin(angle)*r,z=Math.cos(angle)*r-2
    const size=.22+rnd()*1.8
    const m=mesh(p,rock,[0x466285,0x789aba,0xe7f8ff][i%3],0,0,0)
    m.position.set(x,.05,z)
    m.scale.set(size*1.5,size*.85,size)
    m.rotation.y=rnd()*6
  }
  for(let i=0;i<490;i++){
    const x=rnd()*38-19,z=rnd()*26-16
    const m=mesh(p,rock,i%5?0xd5edfe:0x6889ae,x,0,z)
    m.scale.set(.04+rnd()*.16,.01+rnd()*.05,.02+rnd()*.05)
    m.rotation.y=rnd()*.5
  }
  for(let i=0;i<24;i++){
    const x=i<12?-13.8:13.8,z=i%12*2-14
    cyl(p,blue,x,.38,z,.035,.76)
    box(p,i%2?amber:aqua,x,.76,z,.092,.18,.092)
  }
  const beacon=group(p,-9.65,0,-20)
  for(const sign of [-1,1]){
    beam(beacon,ink,v(sign*1.55,.1,0),v(sign*.26,9,0),.14)
    for(let i=0;i<5;i++){
      const y=i*1.65
      beam(beacon,blue,v(sign*(1.55-y*.145),y,0),v(-sign*(1.3-y*.145),y+1.65,0),.065)
    }
  }
  for(const y of [2,5,8,9])box(beacon,y===9?orange:snow,0,y,0,2,.24,1)
  cyl(beacon,ink,0,9.65,0,.15,1.2)
  oval(beacon,light(0xff6845),0,10.35,0,.23)
  const flash=glow(beacon,0xff4626,0,10.35,.31,5.3)
  batch(beacon)
  // Wind farm beyond the playable shelf.
  const rotors:T.Group[]=[]
  for(const [x,z,h] of [[15,-19,7],[20,-23,6],[26,-26,8]]){
    cyl(p,snow,x,h*.5,z,.32,h,.5)
    const rotor=group(p,x,h,z+.2)
    rotors.push(rotor)
    for(let i=0;i<3;i++){
      const blade=group(rotor)
      blade.rotation.z=i*tau/3
      box(blade,snow,0,1.8,0,.22,3.6,.09)
      box(blade,orange,0,3.48,0,.22,.28,.1)
    }
    oval(rotor,blue,0,0,0,.36)
  }
  batch(p)
  return (t:number)=>{
    flash.material.opacity=.25+.75*Math.pow(Math.cos(t*3),8)
    rotors.forEach((r,i)=>r.rotation.z=t*(.7+i*.1))
  }
}
function dome(p:Parent){
  const g=group(p,0,0,-7.4)
  pool(g,0,1,18,17)
  cyl(g,blue,0,.26,0,3.86,.52,1,24)
  cyl(g,snow,0,.56,0,3.83,.09,1,24)
  const lamp=light(0xffbd5d)
  cyl(g,lamp,0,.73,0,3.65,.31,1,24)
  const glass=new T.MeshBasicMaterial({
    color:0xffae48,opacity:.24,transparent:true,depthWrite:false,side:T.DoubleSide
  })
  mesh(g,new T.SphereGeometry(3.7,24,10,0,tau,0,pi/2),glass,0,.68,0)
  // Structural ribs follow meridians and five glass courses.
  function onDome(i:number,j:number){
    const a=i*tau/16,b=j*pi/16
    return v(Math.sin(a)*3.72*Math.cos(b),.68+3.72*Math.sin(b),Math.cos(a)*3.72*Math.cos(b))
  }
  for(let i=0;i<16;i++){
    for(let j=0;j<8;j++)beam(g,i%2?blue:ink,onDome(i,j),onDome(i,j+1),i%2?.043:.082)
    for(const j of [0,2,4,6])beam(g,blue,onDome(i,j),onDome(i+1,j),.043)
    const foot=onDome(i,0)
    cyl(g,ink,foot.x,.56,foot.z,.14,1.1)
    cyl(g,amber,foot.x,1.15,foot.z,.104,.13)
  }
  for(const h of [1.18,2.25,3.34]){
    const ring=mesh(g,new T.TorusGeometry(1.35,.054,6,32),lamp,0,h,0)
    ring.rotation.x=pi/2
  }
  cyl(g,blue,0,4.37,0,.79,.22,.77)
  cyl(g,snow,0,4.53,0,.54,.14)
  cyl(g,ink,0,4.89,0,.045,.72)
  oval(g,aqua,0,5.28,0,.11)
  glow(g,0x85ffec,0,5.28,0,1.35)
  for(let i=0;i<26;i++){
    const t=i*2.399,r=Math.sqrt(i/26)*3.05,x=Math.cos(t)*r,z=Math.sin(t)*r
    const h=.7+(3.2-r)*.38+rnd()*.45
    cyl(g,0x714523,x,h*.5+.6,z,.045,h)
    for(let k=0;k<6;k++){
      const a=k*2.4
      const leaf=mesh(g,rock,[0x258e41,0x81bc26,0x096434][k%3],x+Math.cos(a)*.2,.74+h*k/6,z+Math.sin(a)*.2)
      leaf.scale.set(.19,.51,.16)
      leaf.rotation.order='YXZ'
      leaf.rotation.y=pi*.5-a
      leaf.rotation.x=.9
    }
  }
  const inner=new T.PointLight(0xff9738,33,10)
  inner.position.set(0,2.25,1.35)
  g.add(inner)
  const halo=glow(g,0xff942b,0,2.3,3.6,12,.58)
  const sill=new T.PointLight(0xff9131,11,7.5)
  sill.position.set(0,1.57,4.1)
  g.add(sill)
  box(g,ink,0,1.06,3.54,1.95,2.12,.71)
  box(g,blue,0,1.02,3.92,1.49,1.95,.1)
  for(const side of [-1,1]){
    box(g,gold,.86*side,1.05,3.94,.14,2.1,.12)
    box(g,lamp,.32*side,1.25,3.996,.46,.77,.04)
    box(g,ink,.086*side,1,3.996,.05,2,.04)
  }
  box(g,snow,0,2.24,3.57,2.09,.18,1)
  box(g,lamp,0,2.07,3.97,1.28,.1,.17)
  box(g,blue,0,.084,4.03,2.15,.15,.52)
  batch(g)
  return {g,update:(s:State)=>{
    const alive=clamp(s.heat/35,0,1)
    inner.intensity=alive*25
    sill.intensity=alive*11
    glass.color.setHex(0x81bad6).lerp(new T.Color(0xffae48),alive)
    lamp.color.setHex(0x6e9aba).lerp(new T.Color(0xffbc4d),alive)
    halo.material.opacity=alive*.65
  }}
}
function unit(p:Parent,heating:boolean){
  const x=heating?-6.4:6.4
  const g=group(p,x,0,0)
  const led=light(0xff6f5e)
  const running=heating?0xffa934:0x62ffdb
  const motor=group(g)
  const cable=group(p)
  const start=v(x,.06,0),bend=v(x,.06,-4.7),end=v(0,.06,-7.4)
  for(const [a,b] of [[start,bend],[bend,end]]){
    beam(cable,ink,a,b,.12)
    for(let i=0;i<9;i++){
      const c=a.clone().lerp(b,i/9)
      beam(cable,led,c,a.clone().lerp(b,i/9+.025),.133)
    }
  }
  batch(cable)
  pool(g,.35,.72,8.6,7.7)
  pool(g,.53,1.45,5.3,4.7,0x142a4b,.42)
  cyl(g,ink,0,.12,0,1.69,.25,1,8)
  cyl(g,blue,0,.32,0,1.55,.21,1,8)
  for(let i=0;i<8;i++){
    const a=i*tau/8
    box(g,i%2?gold:snow,Math.sin(a)*1.48,.38,Math.cos(a)*1.48,.58,.16,.22).rotation.y=a
  }
  if(heating){
    cyl(g,ink,0,1.62,0,1,2.4)
    for(let i=0;i<6;i++){
      cyl(g,led,0,.92+i*.3,0,1.015,.16)
    }
    for(const j of [-1,1]){
      const x=j*1.22
      cyl(g,blue,x,1.16,0,.33,1.53)
      cyl(g,orange,x,1.28,0,.36,1.25)
      cyl(g,ink,x,1.97,0,.31,.23)
      cyl(g,snow,x,2.1,0,.26,.07)
      cyl(g,blue,x*.72,2.97,-.31,.17,1.27)
      cyl(g,ink,x*.72,3.57,-.31,.25,.23)
      cyl(g,gold,x*.72,3.37,-.31,.18,.11)
      for(const z of [.8,-.8])box(g,blue,j*.65,1.7,z,.18,2.45,.21)
    }
    cyl(g,orange,0,2.8,0,1.1,.42,.94)
    cyl(g,snow,0,3.04,0,1,.09)
    cyl(motor,ink,0,3.1,0,.61,.16)
    for(let i=0;i<3;i++)box(motor,gold,0,3.21,0,1.04,.08,.139).rotation.y=i*pi/3
  }else{
    for(const j of [-1,1]){
      for(const z of [-.62,.53]){
        beam(g,gold,v(j*1.21,.43,z),v(j*.61,3.43,z),.139)
        beam(g,ink,v(j*1.21,.39,z),v(j*1.09,1,z),.169)
      }
      box(g,blue,j*.94,1.95,0,.31,.21,1.54)
      box(g,led,j*.91,1.94,.78,.17,.16,.04)
    }
    box(g,blue,0,3.45,0,1.94,.52,1.62)
    box(g,snow,0,3.72,0,1.99,.08,1.66)
    box(g,led,0,3.46,.83,1.26,.11,.075)
    cyl(motor,blue,0,2.15,0,.37,2.39)
    cyl(motor,ink,0,1.32,0,.24,1.81,2)
    for(let i=0;i<3;i++){
      const bit=cyl(motor,snow,0,.9+i*.4,0,.55,.1)
      bit.rotation.z=.34
    }
    cyl(motor,gold,0,2.71,0,.54,.58)
    cyl(motor,led,0,2.71,0,.56,.14)
  }
  box(g,ink,0,.79,1.23,1.07,.9,.42)
  box(g,led,0,.96,1.45,.77,.23,.044)
  for(const j of [-1,0,1])box(g,blue,j*.24,.61,1.46,.15,.1,.04)
  const shine=glow(g,running,0,1.31,1.48,5.3)
  batch(g);batch(motor)
  return {g,update:(s:State)=>{
    const on=heating?s.heater&&s.wear<100:s.mine
    led.color.setHex(on?running:0xff5942)
    shine.material.opacity=on?.65+.15*Math.cos(s.tick*.1):0
    motor.rotation.y=0
    motor.position.y=0
    if(on){
      motor.rotation.y=s.tick*(heating?.15:s.boost?.2:.1)
      if(!heating)motor.position.y=.15*Math.sin(s.tick*.066)
    }
  }}
}
function engineer(p:Parent){
  const body=group(p),suit=group(body)
  const coat=0xf65d14
  pool(body,0,0,2.4,1.8)
  const shade=pool(p,0,0,1.8,3.7,0x0b2544,.52)
  shade.rotation.z=.48
  const boots:T.Group[]=[],arms:T.Group[]=[]
  for(const j of [-1,1]){
    const leg=group(suit,j*.176,.64,0)
    boots.push(leg)
    cyl(leg,ink,0,-.23,0,.157,.53)
    cyl(leg,gold,0,-.34,0,.158,.077)
    box(leg,ink,0,-.49,.056,.305,.21,.45)
    const arm=group(suit,j*.4,1.18,0)
    arms.push(arm)
    oval(arm,coat,0,-.22,0,.173,.35,.19)
    cyl(arm,snow,0,-.3,0,.176,.103)
    oval(arm,ink,0,-.56,.046,.153,.167,.167)
  }
  cyl(suit,coat,0,.94,0,.38,.68,.91)
  cyl(suit,ink,0,.65,0,.39,.118)
  cyl(suit,snow,0,1.31,0,.43,.21)
  oval(suit,coat,0,1.65,0,.434,.438,.44)
  oval(suit,ink,0,1.65,.154,.4,.31,.37)
  oval(suit,0x287099,0,1.69,.23,.369,.225,.313)
  box(suit,white,0,1.942,.3,.24,.086,.11)
  for(const j of [-1,1])oval(suit,blue,j*.4,1.64,0,.093,.2,.195)
  box(suit,ink,0,1.036,-.363,.57,.714,.271)
  box(suit,blue,0,1.035,-.51,.44,.54,.093)
  box(suit,aqua,0,1.174,-.563,.3,.083,.04)
  for(const y of [.9,.98])box(suit,ink,0,y,-.57,.29,.041,.04)
  cyl(suit,ink,.24,1.502,-.388,.021,.49)
  oval(suit,amber,.24,1.76,-.388,.039)
  return (s:State)=>{
    body.position.set(s.x,0,s.z)
    shade.position.set(s.x+.26,.018,s.z+.56)
    body.rotation.y=s.heading
    const phase=s.walking?Math.sin(s.stride):0
    suit.position.y=Math.abs(phase)*.105
    boots.forEach((b,i)=>{
      b.rotation.x=(i?1:-1)*phase*.67
      arms[i].rotation.x=-b.rotation.x
    })
  }
}
function drone(p:Parent){
  const g=group(p),d=group(g)
  pool(g,0,0,1.8,1.2)
  box(d,snow,0,0,0,.82,.58,.6)
  box(d,ink,0,0,.296,.69,.36,.064)
  const cell=box(d,gold,0,-.455,0,.49,.34,.5)
  box(cell,light(0xcfed56),0,0,.5,.71,.47,.05)
  const beacon=group(d,0,.42,0)
  const fire=light(0xff823b)
  cyl(beacon,fire,0,0,0,.12,.16)
  const signal=glow(beacon,0xff8046,0,.045,.106,1.7)
  const torch=group(g)
  const arc=beam(torch,aqua,v(-.1,1.35,.14),v(-.94,1.35,.14),.027)
  const tip=group(torch,-.94,1.35,.14)
  const plasma=glow(tip,0x93fffc,0,0,.04,2.5)
  const sparks:T.Mesh[]=[]
  for(let i=0;i<12;i++)sparks.push(box(tip,i%2?amber:white,0,0,0,.022,.095,.022))
  const rotors:T.Mesh[]=[]
  for(const j of [-1,1]){
    box(d,aqua,.141*j,0,.342,.085,.17,.02)
    cyl(d,blue,.53*j,.02,0,.205,.31)
    cyl(d,aqua,.53*j,-.145,0,.175,.067)
    glow(d,0x55ffe8,.53*j,-.22,0,.91)
    rotors.push(box(d,ink,.53*j,.25,0,.698,.04,.083))
  }
  return (s:State)=>{
    g.position.set(s.bx,0,s.bz)
    d.position.y=1.4+.1*Math.cos(s.tick*.061)
    beacon.visible=s.emergency==='active'
    signal.material.opacity=.28+.71*Math.cos(s.tick*.13)**2
    cell.visible=!!s.cargo||beacon.visible
    torch.visible=s.bot==='焊接热芯'
    if(torch.visible){
      const t=s.tick/60
      tip.position.y=1.55+.42*Math.sin(t*3)
      arc.position.y=(d.position.y+tip.position.y)/2
      arc.rotation.z=Math.PI/2+Math.atan2(d.position.y-tip.position.y,.84)
      arc.scale.y=Math.hypot(.84,d.position.y-tip.position.y)
      plasma.material.opacity=.66+.3*Math.sin(t*34)
      sparks.forEach((spark,i)=>{
        const phase=(t*2+i*.618)%1
        const vx=.2+Math.sin(i*8)*.65,vy=.5+Math.cos(i*9)
        spark.position.set(vx*phase,vy*phase-1.2*phase*phase,.07+phase*.35)
        spark.rotation.z=Math.atan2(vx,2.4*phase-vy)
      })
    }
    rotors.forEach(r=>r.rotation.y=s.tick*.675)
  }
}
function flakes(scene:T.Scene){
  const count=1900,points=new Float32Array(3*count)
  const fields=Array.from({length:count},()=>[rnd()*38,rnd()*14,rnd()*26,rnd()*1.5+1])
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.BufferAttribute(points,3))
  const m=new T.PointsMaterial({size:.041,color:0xdaeeff,transparent:true,opacity:.78,depthWrite:false})
  const ps=new T.Points(geo,m)
  ps.frustumCulled=false
  scene.add(ps)
  return (s:State)=>{
    const t=s.tick/60
    geo.setDrawRange(0,s.storm?count:450)
    m.size=s.storm?.057:.037
    fields.forEach(([x,y,z,w],i)=>{
      points[i*3]=(x+t*w*(s.storm?5:.47))%38-19+s.x
      points[i*3+1]=14-(y+t*w)%14
      points[i*3+2]=z-16+s.z
    })
    geo.attributes.position.needsUpdate=true
  }
}
// Let the player see through a foreground building on its far side.
function cutaway(g:T.Group){
  const original=new Map<T.Mesh|T.Sprite,T.Material>()
  const dimmed=new Map<T.Material,T.Material>()
  let hidden=false
  return (hide:boolean)=>{
    if(hidden===hide)return
    hidden=hide
    if(!hide){
      original.forEach((mat,m)=>m.material=mat)
      return
    }
    g.traverse(m=>{
      if(!(m instanceof T.Mesh||m instanceof T.Sprite))return
      const mat=m.material as T.Material
      original.set(m,mat)
      if(!dimmed.has(mat)){
        const d=mat.clone()
        d.transparent=true
        d.opacity=.09
        d.depthWrite=false
        dimmed.set(mat,d)
      }
      m.material=dimmed.get(mat)!
    })
  }
}
export function environment(scene:T.Scene,camera:T.PerspectiveCamera){
  const fog=new T.FogExp2(0x6e91ba,.019)
  scene.fog=fog
  scene.add(new T.HemisphereLight(0xd3e8ff,0x857782,1.55))
  const key=new T.DirectionalLight(0xa3cbff,1.5)
  key.position.set(-5,8,-4)
  scene.add(key)
  const sky=heavens(scene),land=landscape(scene)
  const hut=dome(scene),heater=unit(scene,true),mine=unit(scene,false)
  const cuts=[cutaway(heater.g),cutaway(mine.g),cutaway(hut.g)]
  const human=engineer(scene),bot=drone(scene),snowfall=flakes(scene)
  const cache=group(scene,10,0,-6)
  box(cache,blue,0,.39,0,1.45,.78,.9)
  box(cache,snow,0,.804,0,1.53,.123,.94)
  for(const sign of [-1,1])box(cache,gold,sign*.43,.46,0,.18,.9,.95)
  box(cache,aqua,0,.46,.46,.4,.13,.06)
  cyl(cache,blue,.8,1,0,.036,2)
  box(cache,gold,1.167,1.71,0,.72,.45,.03)
  glow(cache,0xffbc41,.8,2,0,1.3)
  oval(cache,amber,.8,2,0,.072)
  pool(cache,0,.2,3,2.4)
  const sunrise=new T.DirectionalLight(0xffb376,0)
  sunrise.position.set(0,3,-5)
  scene.add(sunrise)
  const tint=new T.Color(1.9,1.36,1.05)
  const skyMat=sky.material as T.MeshBasicMaterial
  return (s:State)=>{
    const t=s.tick/60
    camera.position.set(s.x*.87,7.2,s.z+12.6)
    camera.rotation.x=-.296
    camera.updateMatrixWorld()
    sky.position.set(camera.position.x,7.2,camera.position.z-91)
    const day=clamp((t-171)/9,0,1)
    sunrise.intensity=day*3
    skyMat.color.setScalar(s.storm?.24:1)
    skyMat.color.lerp(tint,day)
    fog.density=s.storm?(t>=135?.053:.044):.015
    fog.color.setHex(s.storm?0x879cbb:0x5785ae).lerp(new T.Color(0xffcb98),day)
    cache.visible=s.cache>0
    cuts[0](s.z<-.55&&Math.abs(s.x+6.4)<2.42)
    cuts[1](s.z<-.55&&Math.abs(s.x-6.4)<2.42)
    cuts[2](s.z<-7.5&&Math.abs(s.x)<4.44)
    heater.update(s);mine.update(s);hut.update(s)
    land(t);human(s);bot(s);snowfall(s)
  }
}
