// Puddle Pilot • seven precision jumps on a water-lily pond
import * as T from '@tide3d/three'
import { Game, levels, physics, audio, ui, GamePanel } from '@tide3d/engine'

const scene = new T.Scene()
const camera = new T.PerspectiveCamera(39, 16/9, .1, 75)
const game = new Game({ systems: [levels, physics, audio, ui], scene, camera, touch: true, panelInput: true })
const tau = Math.PI*2, sin = Math.sin, cos = Math.cos
scene.background = new T.Color(0x9be5d3)
scene.fog = new T.Fog(0x96e1d4, 16, 32)
scene.add(new T.HemisphereLight(0xfff8df, 0x97d8ec, 1.65))
const sun = new T.DirectionalLight(0xffedd1, 2.05)
sun.position.set(-7,12,5)
scene.add(sun)

const ball = new T.SphereGeometry(1,20,12)
const disc = new T.CylinderGeometry(1, .97, 1, 48)
const box = new T.BoxGeometry(1,1,1)
const hoop = new T.TorusGeometry(1,.032,6,48)
const leaf = new T.CylinderGeometry(1,.96,1,40,1,false,.15,tau-.34)
const mats = new Map<number,T.MeshLambertMaterial|T.MeshBasicMaterial>()
function part(p:T.Object3D,g:T.BufferGeometry,c:number,x:number,y:number,z:number,w:number,h:number,d:number,flat=false){
  const id=flat ? -c-1 : c
  if(!mats.has(id)) mats.set(id,flat?new T.MeshBasicMaterial({color:c}):new T.MeshLambertMaterial({color:c}))
  const m=new T.Mesh(g,mats.get(id))
  m.position.set(x,y,z)
  m.scale.set(w,h,d)
  p.add(m)
  return m
}
function group(p:T.Object3D,x=0,y=0,z=0){
  const g = new T.Group()
  p.add(g)
  g.position.set(x,y,z)
  return g
}
function ring(p:T.Object3D,c:number,x:number,y:number,z:number,r:number){
  const m=part(p,hoop,c,x,y,z,r,r,r,true)
  m.rotation.x=-Math.PI/2
  return m
}
const white=0xfffbe4, gold=0xffcc35, ink=0x102f3e, mint=0xb5f273, coral=0xff7451
const pond=part(scene,box,0x188f99,0,-.46,-17,120,.1,120,true)
// An invisible contact plane gives each throw the same landing height.
const surface = new T.Group()
scene.add(surface)
game.physics.attach(surface,{type:'static',size:[100,.2,140]})
surface.position.y = -.1

let seed = 419
function rand(){ seed=seed*16807%2147483647; return seed/2147483647 }
for(let j=0;j<215;j++){
  const x=rand()*24-12,z=7-rand()*54
  part(scene,disc,j%4?0x1e9da2:0x168790,x,-.407,z,.2+rand()*1.6,.004,.12+rand()*.44,true)
  part(scene,ball,j%5?0x44b4b1:0xabead4,x,-.39,z,.07+rand()*.22,.008,.018,true)
}
for(const side of [-1,1]) for(let j=0;j<23;j++){
  const x=side*(5.5+rand()*3.5),z=4-j*2.2,r=.6+.62*rand()
  const g=group(scene,x,-.35,z)
  g.rotation.y=rand()*tau
  part(g,disc,0x127780,.22,-.048,.23,r*1.15,.03,r*1.1,true)
  part(g,leaf,j%2?0x409e65:0x72bb56,0,0,0,r,.12,r)
  if(j%2===0){
    for(let k=0;k<7;k++){
      const a=tau*k/7
      const petal=group(g)
      petal.rotation.y=a
      part(petal,ball,k%2?0xff99ad:0xffc6ca,0,.23,.25,.16,.13,.34).rotation.x=-.46
    }
    part(g,ball,0xffb533,0,.34,0,.19,.15,.19)
  } else {
    for(let k=0;k<4;k++){
      const h=.55+rand()*.95
      const reed=group(g,.23*k-.4,0,0)
      reed.rotation.z=.3-k*.19
      part(reed,disc,0x367653,0,h/2,0,.038,h,.038)
      part(reed,ball,k%2?0xf59548:0xffce67,0,h,0,.08,.28,.08)
    }
  }
}
const fish = Array.from({length:12},(_,i)=>{
  const g=group(scene)
  part(g,ball,i%2?0xff9347:0xfce9c3,0,0,0,.18,.08,.43,true)
  part(g,ball,i%2?0xffdfad:0xea7353,0,.024,.13,.17,.08,.14,true)
  for(const s of [-1,1]) part(g,ball,0xffab68,s*.08,0,-.42,.08,.05,.19,true).rotation.y=-s*.48
  return g
})

const route = [[0,0,0],[0,-5,0],[2,-9,0],[-2,-15,.8],[-3,-19,1],[1,-25,1.25],[3,-30,1.45],[-1,-34,1.6]]
const pads=route.map(([x,z,drift],i)=>{
  const g=group(scene,x,0,z)
  const r=i===0?1.65:1.68-i*.085
  part(g,disc,0x116f79,.16,-.393,.21,r*1.08,.025,r*1.07,true)
  ring(g,0x5ac6b8,0,-.376,0,r*1.09)
  part(g,leaf,0x298556,0,-.225,0,r,.34,r).rotation.y=.83+i*1.75
  part(g,leaf,i===7?0xffbe53:0xa1dc52,0,-.065,0,r,.128,r).rotation.y=.83+i*1.75
  part(g,disc,i===7?0xff8556:0x69bc46,0,.009,0,r*.81,.02,r*.81)
  const target=group(g)
  ring(target,white,0,.05,0,r*.8)
  part(target,disc,0xffe893,0,.03,0,.52,.02,.52,true)
  part(target,disc,0xff8751,0,.05,0,.38,.02,.38,true)
  const beacon=group(target,0,.9,0)
  part(beacon,new T.OctahedronGeometry(.29),gold,0,0,0,1,1.38,1)
  part(beacon,new T.OctahedronGeometry(.1),white,0,.56,0,.8,1.5,.8,true)
  target.visible=i===1
  return {g,target,beacon,r,x,z,drift}
})
const duck=group(scene,0,.5,0)
const body=game.physics.attach(duck,{type:'dynamic',size:[.5,1,.5]})
const model=group(duck,0,-.48,0)
part(model,ball,0xffb523,0,.39,0,.54,.42,.61)
part(model,ball,0xffe04c,0,.92,.14,.55,.51,.53)
part(model,ball,0xff7d30,0,.8,.66,.29,.106,.25)
part(model,ball,0xeb562d,0,.735,.64,.25,.063,.22)
part(model,ball,gold,0,.53,-.52,.23,.18,.28).rotation.x=.45
part(model,ball,coral,0,.62,0,.51,.12,.515)
part(model,disc,ink,0,1.34,.07,.38,.12,.38)
part(model,disc,white,0,1.46,.065,.39,.16,.39)
part(model,ball,coral,0,1.57,.065,.105,.08,.105)
const wings=[-1,1].map(s=>{
  part(model,ball,ink,s*.246,1,.594,.066,.096,.046,true)
  part(model,ball,white,s*.246-.013,1.032,.634,.021,.025,.015,true)
  part(model,ball,0xff9752,s*.37,.87,.51,.09,.049,.048)
  return part(model,ball,0xffdc52,s*.49,.39,-.02,.17,.25,.34)
})
const shadow=part(scene,disc,0x14625e,0,.08,0,.44,.012,.33,true)
const guide=group(scene)
const aim=group(guide)
ring(aim,ink,0,0,0,.635)
ring(aim,white,0,.01,0,.59)
for(let i=0;i<4;i++){
  const tick=group(aim)
  tick.rotation.y=i*tau/4
  part(tick,box,white,0,0,.69,.085,.07,.31,true)
}
const dots=Array.from({length:13},()=>part(guide,ball,white,0,0,0,.06,.06,.06,true))
const splash=Array.from({length:18},(_,i)=>part(scene,ball,i%3?white:gold,0,0,0,.06,.1,.06,true))
const wave=ring(scene,white,0,0,0,1)
splash.forEach(m=>m.visible=false)
wave.visible=false

type State='ready'|'aim'|'flight'|'land'|'splash'|'won'|'lost'
let state:State='ready'
let stage=0, lives=3, score=0, age=0, clock=0, dx=0, range=5, streak=0
let cx=0,cz=0,hitX=0,hitZ=0,feedback=''
const hud=new GamePanel(1140,80)
const prompt=new GamePanel(820,72)
game.ui.mount(hud,{x:.055,y:.045,width:.89,height:.111})
game.ui.mount(prompt,{x:.18,y:.855,width:.64,height:.1})
function paint(){
  hud.clear()
  hud.rect(0,0,290,72,ink).rect(0,0,8,72,gold).text('PUDDLE PILOT',24,23,{scale:3,color:white})
  hud.rect(842,0,298,72,ink).text('PTS '+String(score).padStart(4,'0'),862,24,{scale:3,color:gold})
  for(let i=0;i<3;i++) hud.rect(1030+i*32,23,23,25,i<lives?coral:0x386070)
  for(let i=0;i<7;i++) hud.rect(380+i*56,26,44,13,i<stage?gold:i===stage?white:0x125667)
  prompt.clear()
  const end=state==='won'||state==='lost'
  const label=state==='ready'?'ARROWS AIM   LAND ON 7 LILIES':state==='aim'?'AIM WITH ARROWS   CENTER +50':end?(state==='won'?'FINISH   '+score+' POINTS':'OUT OF LIVES') : feedback
  prompt.rect(0,0,820,72,ink).text(label,20,24,{scale:3,color:white})
  if(end||state==='aim'||state==='ready') prompt.button('interact',562,6,252,60,{label:end?'PLAY AGAIN':'SPACE  JUMP',scale:3,color:ink,background:gold})
  else prompt.rect(578,32,218,7,mint)
}
function reset(){
  stage=age=clock=score=dx=streak=0
  range=5; lives=3; state='ready'; feedback=''
  cx=cz=0
  body.teleport(0,.5,0)
  pads.forEach((pad,i)=>{pad.g.position.x=pad.x; pad.target.visible=i===1})
  paint()
}
function launch(){
  if(state==='won'||state==='lost'){reset(); return}
  if(state!=='ready'&&state!=='aim') return
  state='flight'; age=0; feedback='IN FLIGHT'
  body.applyImpulse(0,9.15,0)
  game.audio.play('jump')
  paint()
}
game.input.on('jump',launch)
game.input.on('interact',launch)
game.input.on('restart',reset)
function land(){
  const p=pads[stage+1]
  hitX=duck.position.x; hitZ=duck.position.z
  const distance=Math.hypot(hitX-p.g.position.x,hitZ-p.z)
  age=0
  body.move(0,0)
  if(distance<=p.r){
    state='land'
    stage++
    p.target.visible=false
    const perfect=distance<.52
    streak=perfect?streak+1:0
    const gained=100+(perfect?50:0)+Math.max(0,streak-1)*25
    score+=gained
    feedback=(perfect?'BULLSEYE  +':'TOUCHDOWN  +')+gained
    game.audio.play(perfect?'pickup':'switch')
  }else{
    state='splash'; lives--; streak=0
    feedback='SPLASH   TRY AGAIN'
    game.audio.play('hit')
  }
  paint()
}
function view(t:number){
  const base=pads[stage].g.position
  const flying=state==='flight', aiming=state==='ready'||state==='aim'
  const settled=state==='land'||state==='splash'
  const u=age/60
  const follow=flying?Math.min(1,u)*.65:0
  cx+=(base.x*.52+dx*follow*.5-cx)*.105
  cz+=(base.z-range*follow-cz)*.105
  camera.position.set(cx,9.4,cz+7.5)
  camera.lookAt(cx,0,cz-2.3)
  guide.visible=aiming
  aim.position.set(base.x+dx,.13,base.z-range)
  dots.forEach((m,i)=>{
    const k=(i+1)/15
    m.position.set(base.x+dx*k,.54+9*k*(1-k),base.z-range*k)
    m.scale.setScalar(.047+.03*(1+sin(i*.75-t*9)))
  })
  const tuck=state==='land'?Math.max(0,1-age/12):0
  model.position.y=-.48-(state==='splash'?Math.min(2,u*5):0)
  model.scale.set(1+tuck*.2,1-tuck*.35,1+tuck*.2)
  model.rotation.y=flying?Math.PI-Math.atan2(dx,range):.45*sin(t*1.8)
  model.rotation.x=flying?(u-.5)*.95:0
  wings.forEach((wing,i)=>wing.rotation.z=(i*2-1)*(flying?1.3+.41*sin(t*27):.19+.09*sin(t*4)))
  shadow.visible=state!=='splash'
  shadow.position.set(duck.position.x,.077,duck.position.z)
  const burst=settled&&u<.53
  wave.visible=burst
  wave.position.set(hitX,state==='land'?.09:-.35,hitZ)
  wave.scale.setScalar(.3+2.9*u)
  splash.forEach((m,i)=>{
    m.visible=burst
    if(!burst)return
    const a=i*2.4, r=u*(2+i%4*.68)
    m.position.set(hitX+cos(a)*r,.04+u*(4+i%3-10*u),hitZ+sin(a)*r)
    m.scale.setScalar((.53-u)*.19)
  })
  fish.forEach((g,i)=>{
    const a=t*.49+i*1.89
    g.position.set((i%2?1:-1)*(3.6+1.45*cos(a)),-.35,2-3.3*i+1.45*sin(a))
    g.rotation.y=(i%2?-a:a)+.13*sin(t*6)
  })
  const next=pads[stage+1]
  if(next){
    next.beacon.rotation.y=t*2.7
    next.beacon.position.y=.93+sin(t*3)*.11
    next.beacon.visible=!flying
  }
}
game.onTick(({tick})=>{
  age++
  if(state==='ready'||state==='aim'||state==='flight'){
    const p=pads[stage+1]
    clock++
    p.g.position.x=p.x+p.drift*sin((clock-120)*(.016+stage*.003))
    if(state!=='flight'){
      const axis=(a:string,b:string)=>Number(game.input.held(a))-Number(game.input.held(b))
      dx=Math.max(-6,Math.min(6,dx+.1*axis('right','left')))
      range=Math.max(2.6,Math.min(7.4,range+.1*axis('up','down')))
    }else{
      body.move(dx,-range)
      if(age>25&&duck.position.y<=.505) land()
    }
  }else if(state==='land'||state==='splash'){
    const pad=pads[stage].g.position
    if(state==='land'&&age<=15) body.move((pad.x-hitX)*4,(pad.z-hitZ)*4)
    else body.move(0,0)
    if(age>=42){
      body.teleport(pad.x,.5,pad.z)
      if(stage===7){state='won';game.audio.play('win')}
      else if(!lives) state='lost'
      else{
        if(state==='land'){dx=0;range=5}
        state='aim'
        pads[stage+1].target.visible=true
      }
      age=clock=0
      paint()
    }
  }
  view(tick/60)
})
game.levels.add('pond',level=>{
  level.inspect('pilot',()=>({state,stage,score,lives,dx,range,age,clock,streak}))
})
game.levels.go('pond')
paint()
view(0)
game.start()
