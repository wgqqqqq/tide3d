import * as T from '@tide3d/three'
import { Bloom, Game, GamePanel, StudioLighting, ui } from '@tide3d/engine'

export const scene = new T.Scene()
export const camera = new T.OrthographicCamera(-9.28, 9.28, 5.8, -5.8, .1, 80)
camera.position.set(0, 20.32, 18)
camera.lookAt(0, .32, 0)
export const renderer = new T.WebGLRenderer({ antialias: true })
renderer.setPixelRatio(1)
renderer.setSize(1280, 800)
renderer.shadowMap.enabled = true
renderer.toneMapping = T.ACESFilmicToneMapping
document.body.appendChild(renderer.domElement)

const game = new Game({
  scene, camera, renderer, systems: [ui], saveKey: 'prism-workshop',
  keys: { Space: 'ignite', KeyR: 'restart', KeyP: 'save' }
})
game.postProcess = new Bloom({ threshold: .92, strength: .84, radius: 1.35, samples: 4 })
scene.background = new T.Color(0x10192f)
const {sun, sky} = new StudioLighting(scene, { radius: 10, intensity: .43 })
sun.position.set(-7, 10, 4)
sun.color.setHex(0xffe4be)
sun.intensity = 2.2
sun.shadow.mapSize.set(2048, 2048)
sky.color.setHex(0xb5dfff)
sky.intensity = .8

const cyan = 0x28edff, amber = 0xff9232, mint = 0x52ffbd
const sides = [-1, 1]
const tau = Math.PI * 2
const surface = (color:number, metalness=.5, roughness=.46) =>
  new T.MeshStandardMaterial({ color, metalness, roughness })
const lamp = (emissive:number, emissiveIntensity=2) =>
  new T.MeshStandardMaterial({ color:0x090b11, emissive, emissiveIntensity, roughness:.2 })
const iron = surface(0x222e43), black = surface(0x091125), steel = surface(0x526786)
const brass = surface(0xf1ac58,.74,.28), copper = surface(0xb36134,.65,.36)
const enamel = surface(0xf8ecce,.08,.24), gold = lamp(0xffbe63,1.4), ice = lamp(0xbbffff,2)
const cube = new T.BoxGeometry()
const drum = new T.CylinderGeometry(1,1,1,48)
const ball = new T.SphereGeometry(1,24,16)
const gem = new T.OctahedronGeometry()
const hoop = new T.TorusGeometry(1,.033,8,64)

// A small bevel catches the light around the helmet and enamel panels.
function softenedBox() {
  const geo = new T.BoxGeometry(1,1,1,8,8,8)
  const p = geo.attributes.position, n = geo.attributes.normal
  const v = new T.Vector3(), core = new T.Vector3()
  for (let i=0;i<p.count;i++) {
    v.fromBufferAttribute(p,i)
    core.copy(v).clampScalar(-.32,.32)
    v.sub(core).normalize()
    n.setXYZ(i,v.x,v.y,v.z)
    v.multiplyScalar(.18).add(core)
    p.setXYZ(i,v.x,v.y,v.z)
  }
  return geo
}
const rounded = softenedBox()
function put<O extends T.Object3D>(parent:T.Object3D, obj:O, x:number,y:number,z:number) {
  obj.position.set(x,y,z)
  parent.add(obj)
  return obj
}
function shape(parent:T.Object3D, geo:T.BufferGeometry, mat:T.Material,
               x:number,y:number,z:number,w:number,h:number,d:number, cast=true) {
  const obj = put(parent,new T.Mesh(geo,mat),x,y,z)
  obj.scale.set(w,h,d)
  obj.castShadow = cast
  obj.receiveShadow = true
  return obj
}
const block = (p:T.Object3D, m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number) =>
  shape(p,cube,m,x,y,z,w,h,d)
const disk = (p:T.Object3D, m:T.Material,x:number,y:number,z:number,r:number,h:number) =>
  shape(p,drum,m,x,y,z,r,h,r)
function ring(p:T.Object3D,m:T.Material,x:number,y:number,z:number,r:number) {
  const obj = shape(p,hoop,m,x,y,z,r,r,r,false)
  obj.rotation.x = Math.PI/2
  return obj
}
const group = (p:T.Object3D,x:number,y:number,z:number) => put(p,new T.Group(),x,y,z)
const light = (color:number,x:number,y:number,z:number,power:number,range:number) =>
  put(scene,new T.PointLight(color,power,range),x,y,z)

// Floating workbench with an inset field of individually machined plates.
block(scene,black,0,-.42,0,14.85,.65,10.85)
block(scene,copper,0,-.52,0,14.9,.075,10.9)
function brushedPlate() {
  const size=64, normals=new Uint8Array(size*size*4), finish=normals.slice()
  for(let y=0;y<size;y++) for(let x=0;x<size;x++){
    const i=(x+size*y)*4
    const lip=(v:number)=>v<2?-39:v>61?39:0
    const grain=5*Math.sin(x*91+y*13)+8*Math.sin(y*41)
    normals.set([128+lip(x),128+lip(y)+grain*.4,250,255],i)
    finish.set([0,180+grain*3,203+grain,255],i)
  }
  function texture(bytes:Uint8Array) {
    const map=new T.DataTexture(bytes,size,size)
    map.minFilter=map.magFilter=T.LinearFilter
    map.needsUpdate=true
    return map
  }
  const finishMap=texture(finish)
  return {normalMap:texture(normals),roughnessMap:finishMap,metalnessMap:finishMap}
}
// Each plate carries the same machined lip and brushed grain.
const brush=brushedPlate()
const tiles=[0x3a506c,0x374a65,0x3d516d].map(color=>new T.MeshStandardMaterial({
  ...brush,color,metalness:.58,roughness:.72
}))
for(let i=0;i<14;i++) for(let j=0;j<10;j++){
  const x=i-6.5,z=j-4.5
  shape(scene,cube,tiles[(i*7+j*j+3*i*j)%3],x,-.06,z,.988,.12,.988,false)
  if((i+j)%2===0) for(const s of sides)
    shape(scene,drum,iron,x+.413*s,.001,z+.413*s,.026,.01,.026,false)
}
for(const s of sides) {
  block(scene,iron,7.2*s,.1,0,.4,.6,10.8)
  block(scene,brass,7.03*s,.4,0,.045,.04,10.8)
  block(scene,iron,0,.04,s*5.2,14,.4,.4)
  block(scene,brass,0,.24,s*5.03,14,.045,.05)
  for(let j=-4;j<=4;j++){
    block(scene,steel,7.23*s,.45,j,.27,.1,.92)
    block(scene,j%3===0?gold:black,7.23*s,.51,j,.08,.025,.6)
  }
  for(let j=-3;j<=3;j++) {
    block(scene,steel,j*2,.27,s*5.23,1.88,.12,.28)
    block(scene,black,j*2,.337,s*5.23,1.55,.02,.095)
    block(scene,gold,j*2,.353,s*5.23,.58,.018,.045)
  }
  for(const end of sides) {
    disk(scene,black,7*s,.15,5*end,.42,.88)
    disk(scene,brass,7*s,.61,5*end,.39,.1)
    disk(scene,iron,7*s,.67,5*end,.3,.08)
    ring(scene,gold,7*s,.72,5*end,.23)
    disk(scene,steel,7*s,.73,5*end,.16,.09)
  }
}
const fans:T.Group[]=[]
block(scene,black,0,.39,0,5,.78,1)
block(scene,copper,0,.24,0,4.98,.08,1.015)
for(let i=-2;i<=2;i++){
  const x=.987*i
  shape(scene,rounded,steel,x,.82,0,.956,.23,.96)
  disk(scene,black,x,.94,0,.409,.04)
  ring(scene,brass,x,.988,0,.398)
  const fan=group(scene,x,.978,0)
  fans.push(fan)
  for(let j=0;j<8;j++){
    const fin=group(fan,0,0,0)
    fin.rotation.y=j*tau/8
    block(fin,copper,0,0,.217,.105,.045,.258).rotation.y=.36
  }
  disk(fan,brass,0,.035,0,.115,.065)
  disk(fan,iron,0,.078,0,.067,.037)
  block(scene,steel,x,.535,.505,.9,.32,.032)
  for(let j=-3;j<=3;j++) block(scene,black,x+j*.11,.535,.527,.053,.23,.02).rotation.z=-.35
}

// The striped split door retracts into the rear rail.
const signal = lamp(mint,0)
const gateLight = light(mint,0,1.1,-3.6,0,4.7)
disk(scene,iron,0,.017,-3,1,.052)
ring(scene,signal,0,.076,-3,.96)
for(const s of sides) {
  block(scene,signal,.154*s,.078,-3,.46,.04,.105).rotation.y=-.68*s
  block(scene,iron,s*1.15,.96,-4.66,.39,2.12,.66)
  block(scene,brass,s*1.15,1.97,-4.65,.46,.22,.77)
  block(scene,signal,s*1.15,1.08,-4.31,.12,1.39,.06)
}
block(scene,iron,0,2.05,-4.66,2.82,.28,.63)
block(scene,signal,0,2.2,-4.66,1.9,.04,.095)
block(scene,signal,0,1,-4.99,1.98,1.88,.04)
const shutters=sides.map(s=>{
  const leaf=group(scene,.48*s,0,-4.68)
  block(leaf,steel,0,.93,0,.935,1.86,.24)
  for(let j=0;j<5;j++) block(leaf,iron,0,.24+j*.34,.13,.74,.24,.08)
  block(leaf,copper,-s*.38,.95,.17,.1,1.83,.1)
  block(leaf,gold,-s*.17,1,.2,.13,.5,.048)
  return leaf
})

function station(s:number,color:number) {
  const root=group(scene,5*s,0,-3)
  const beam=lamp(color,.1), rim=lamp(color,1)
  const glow=light(color,s*5,1.28,-3,3.2,4.6)
  const glass=new T.MeshPhysicalMaterial({
    color, roughness:.09, transmission:.65, thickness:.36, ior:1.52,
    emissive:color, emissiveIntensity:.64, clearcoat:1
  })
  // The lens hovers off the back of the pad, leaving its center free.
  disk(root,black,0,.01,0,1.06,.055)
  disk(root,steel,0,.045,0,.954,.061)
  disk(root,iron,0,.079,0,.775,.02)
  ring(root,rim,0,.116,0,.97)
  ring(root,beam,0,.123,0,.73)
  ring(root,rim,0,.108,0,.35)
  for(let j=0;j<24;j++){
    const tick=group(root,0,.098,0)
    tick.rotation.y=tau*j/24
    block(tick,j%3===0?rim:brass,0,0,.855,.044,.028,.135)
  }
  disk(root,iron,0,.27,-.86,.45,.48)
  disk(root,brass,0,.53,-.86,.477,.12)
  disk(root,iron,0,.62,-.86,.363,.073)
  ring(root,rim,0,.68,-.86,.298)
  disk(root,beam,0,.666,-.86,.213,.035)
  const optic=group(root,0,1.36,-.86)
  const jewel=shape(optic,gem,glass,0,0,0,.37,.59,.37)
  ring(optic,brass,0,0,0,.7).rotation.x=.47
  const track=ring(optic,rim,0,0,0,.57)
  for(const k of sides) shape(optic,ball,brass,.7*k,0,0,.09,.09,.09)
  const connection=block(root,beam,-s*2.5,.035,-.32,3.16,.027,.078)
  block(root,iron,-s*2.5,.013,-.32,3.19,.016,.18)
  const pulse=block(root,rim,0,.06,-.32,.29,.038,.1)
  block(scene,beam,.45*s,2.075,-4.322,.6,.13,.06)
  // Painted route arrows curve around the wall.
  const paint=surface(color,.24,.44)
  for(let i=0;i<6;i++) {
    const arrow=group(scene,s*Math.min(1.54+i*1.19,5),.012,i<3?3-i*.22:1.6-(i-3)*1.46)
    arrow.rotation.y=i<3 ? .18*s : s*Math.PI/2
    for(const k of sides) block(arrow,paint,-s*.06,0,.105*k,.083,.016,.294).rotation.y=-s*k*.65
  }
  const motes=Array.from({length:10},()=>shape(root,gem,rim,0,0,0,.032,.065,.032,false))
  return (on:boolean,near:boolean,t:number)=>{
    glow.intensity=on?18+2*Math.sin(5*t):near?7:3.2
    rim.emissiveIntensity=on?3:near?2.4:1+.34*Math.sin(t*3)
    beam.emissiveIntensity=on?2.7:.13
    glass.emissiveIntensity=on?3:.58
    optic.position.y=1.41+(on ? .24 : 0)+.08*Math.sin(t*3)
    jewel.rotation.y=t*(on?3:.87)
    track.rotation.x=t*(on?3:.76)
    connection.visible=on
    pulse.visible=on
    pulse.position.x=-s*(1.1+2.87*(t%1))
    motes.forEach((dot,i)=>{
      const a=t*1.6+i*2.4, h=(t*.65+i/10)%1
      dot.visible=on
      dot.position.set(Math.cos(a)*.85,.12+h*1.74,Math.sin(a)*.85)
      dot.scale.setScalar(.065*(1-h))
    })
  }
}
const west=station(-1,cyan), east=station(1,amber)

const pink=0xff59c9
const pad=group(scene,0,0,1.6)
const dial=group(pad,0,.085,0)
const alignment=lamp(pink,.16)
const padLight=light(pink,0,1,1.6,0,3)
disk(pad,iron,0,.019,0,.98,.05)
ring(pad,brass,0,.059,0,.86)
ring(pad,alignment,0,.082,0,.70)
ring(pad,alignment,0,.082,0,.28)
for(let i=0;i<4;i++){
  const mark=group(dial,0,0,0)
  mark.rotation.y=i*Math.PI/2
  block(mark,alignment,0,0,.61,.085,.03,.52)
  block(mark,brass,0,0,.91,.21,.04,.08)
}

// Tinker has a tilting porcelain helmet, a pair of lenses and geared ankles.
const robot=group(scene,0,0,3), body=group(robot,0,0,0)
const porcelain=(parent:T.Group,x:number,y:number,z:number,w:number,h:number,d:number)=>
  shape(parent,rounded,enamel,x,y,z,w,h,d)
porcelain(body,0,.56,0,.52,.5,.41)
disk(body,brass,0,.69,0,.29,.12)
const head=group(body,0,1.06,0)
head.rotation.x=-.62
porcelain(head,0,0,0,.87,.65,.61)
shape(head,rounded,black,0,-.02,.254,.751,.495,.19)
block(head,brass,-.20,.406,0,.045,.22,.045)
shape(head,ball,gold,-.2,.516,0,.08,.08,.08)
const eyes:T.Mesh[]=[],legs:T.Group[]=[],arms:T.Group[]=[]
for (const s of sides) {
  eyes.push(shape(head,ball,ice,s*.152,.01,.344,.052,.105,.032))
  disk(head,brass,s*.446,0,0,.166,.091).rotation.z=Math.PI/2
  disk(head,iron,s*.495,0,0,.108,.023).rotation.z=Math.PI/2
  const arm=group(body,s*.342,.6,0)
  arms.push(arm)
  shape(arm,ball,brass,0,0,0,.119,.11,.124)
  porcelain(arm,0,-.143,0,.177,.24,.23)
  shape(arm,ball,iron,0,-.29,.02,.095,.107,.11)
  const leg=group(robot,s*.157,.34,0)
  legs.push(leg)
  disk(leg,copper,0,-.076,0,.086,.24)
  shape(leg,rounded,iron,0,-.239,.036,.254,.184,.379)
  porcelain(leg,0,-.189,.106,.249,.151,.245)
}
const pilot=light(0xffd38b,0,1.88,3,2.2,2.8)

const top=new GamePanel(1100,66), bottom=new GamePanel(1100,62), outcome=new GamePanel(530,142)
game.ui.mount(top,{x:90/1280,y:5/800,width:1100/1280,height:66/800})
game.ui.mount(bottom,{x:90/1280,y:728/800,width:1100/1280,height:62/800})
game.ui.mount(outcome,{x:375/1280,y:329/800,width:530/1280,height:142/800})

type Run={
  x:number; z:number; west:boolean; east:boolean; calibrated:boolean
  frames:number; phase:'play'|'won'|'lost'
}
const initial:Run={x:0,z:3,west:false,east:false,calibrated:false,frames:2700,phase:'play'}
let run={...initial}
let notice='',noticeLife=0
function flash(message:string) {
  notice=message
  noticeLife=100
}
const near=(x:number,z=-3)=>Math.hypot(run.x-x,run.z-z)<=1+1e-10
const white=0xfff4db, muted=0x9eafce, slate=0x28364e, red=0xff6558
let lastHeader='',lastFooter='',lastPhase=''
function hud() {
  const {phase,west,east,frames}=run
  const n=Number(west)+Number(east), seconds=Math.ceil(frames/60)
  const header=[west,east,seconds].join()
  if(lastHeader!==header) {
    lastHeader=header
    top.clear()
    for(let i=-6;i<=6;i++) {
      const dx=(6-Math.abs(i))*3
      top.rect(27-dx,30+i*3,dx+3,3,cyan)
      top.rect(31,30+i*3,dx+3,3,amber)
    }
    top.text('PRISM',68,18,{scale:4,gap:6,color:white})
    top.text('WORKSHOP',214,25,{scale:2,gap:3,color:muted})
    const energy=seconds>10?white:red
    top.text(String(seconds).padStart(2,'0'),388,14,{scale:5,color:energy})
    for(let i=0;i<45;i++) top.rect(464+i*6,21,4,22,i<seconds?energy:slate)
    top.text('LENSES',834,25,{scale:2,gap:3,color:muted})
    top.text(n+' / 2',942,22,{scale:3,color:white})
    for(const s of sides) {
      const x=s<0?1042:1076,c=s<0?cyan:amber
      top.rect(x-2,20,24,24,c)
      if(!(s<0?west:east)) top.rect(x+1,23,18,18,0x0e1527)
    }
  }
  const ready=(!west&&near(-5))||(!east&&near(5))
  const target=west?'LIGHT THE AMBER LENS':east?'LIGHT THE BLUE LENS':'LIGHT BOTH LENSES'
  const task=noticeLife>0 ? notice
    : phase!=='play' ? 'PRESS R TO RESTART'
    : run.calibrated ? 'ENTER THE GREEN GATE'
    : n===2 ? (near(0,1.6) ? 'SPACE TO CALIBRATE' : 'PINK PAD BELOW WALL')
    : ready ? 'PRESS SPACE' : target
  if(lastFooter!==task) {
    lastFooter=task
    bottom.clear()
    function key(x:number,code:string,desc:string) {
      const w=code.length*12+18
      bottom.rect(x,15,w,30,slate).rect(x,43,w,2,muted)
      bottom.text(code,x+10,23,{scale:2,color:white})
      bottom.text(desc,x+w+12,23,{scale:2,color:muted})
    }
    key(8,'ARROWS','MOVE')
    key(202,'SPACE','USE')
    key(847,'P','SAVE')
    key(975,'R','RESET')
    const color=ready||run.calibrated ? mint : n===2 ? pink : east ? cyan : 0xffbb63
    bottom.text(task,574,20,{scale:3,align:'center',color})
  }
  if(lastPhase!==phase) {
    lastPhase=phase
    outcome.clear()
    if(phase!=='play'){
      const won=phase==='won',c=won?mint:red
      outcome.rect(0,0,530,142,c).rect(3,3,524,136,0x121b2b)
      outcome.text(won?'ESCAPED':'LIGHT LOST',265,33,{align:'center',scale:6,color:c})
      outcome.text('PRESS R TO RESTART',265,99,{align:'center',scale:2,gap:4,color:white})
    }
  }
}
let gait=0, door=0
function display(moving=false,dx=0) {
  const {x,z,west:w,east:e,frames,phase,calibrated}=run
  scene.userData.trial={x,z,west:w,east:e,calibrated,remaining:frames/60,phase}
  const t=(2700-frames)/60
  robot.position.set(x,.015,z)
  pilot.position.set(x,1.85,z+.57)
  body.position.y=Math.sin(t*4)*.023+(moving ? .046*Math.abs(Math.cos(gait)) : 0)
  robot.rotation.y=dx*.54
  const blinking=phase==='play' && t%3.4>3.26
  eyes.forEach(eye=>eye.scale.y=phase==='lost'||blinking ? .012 : .105)
  for(let i=0;i<2;i++){
    const stride=moving?sides[i]*Math.cos(gait):0
    legs[i].rotation.x=stride*.7
    arms[i].rotation.x=-stride*.6
    arms[i].rotation.z=sides[i]*(phase==='won'?2.37:.15)
  }
  west(w,near(-5),t)
  east(e,near(5),t)
  const pending=w&&e&&!calibrated
  dial.rotation.y=pending?t*1.9:0
  alignment.emissive.setHex(calibrated?mint:pink)
  alignment.emissiveIntensity=calibrated?2:pending?2.5+Math.sin(t*6):.16
  padLight.color.copy(alignment.emissive)
  padLight.intensity=calibrated?6:pending?5+Math.sin(t*6)*2:0
  gateLight.intensity=calibrated?12:0
  signal.emissiveIntensity=calibrated?2.2:.06
  shutters.forEach((leaf,i)=>leaf.position.x=sides[i]*(.48+door*.985))
  fans.forEach((fan,i)=>fan.rotation.y=(i%2?-1:1)*t*2.3)
  sun.intensity=1.34+.86*frames/2700
  hud()
}

// One 1/60 s sweep is shorter than the thinnest solid. Resolve each
// component against the wall expanded by the player's half extents.
function move(dx:number,dz:number) {
  let {x,z}=run
  x=T.MathUtils.clamp(x+dx*4/60,-6.65,6.65)
  if(Math.abs(z)<.85 && Math.abs(x)<2.85) x=Math.sign(run.x)*2.85
  z=T.MathUtils.clamp(z+dz*4/60,-4.65,4.65)
  if(Math.abs(x)<2.85 && Math.abs(z)<.85) z=Math.sign(run.z)*.85
  const moved=x!==run.x||z!==run.z
  run.x=x
  run.z=z
  return moved
}

game.onTick(()=>{
  if(noticeLife>0) noticeLife--
  if(game.input.pressed('restart')) {
    run={...initial}
    door=gait=0
    try {
      game.restart(null)
      flash('RESET')
    } catch {
      flash('SAVE NOT CLEARED')
    }
    display()
    return
  }
  const [dx,dz]=game.input.axis()
  let moving=false
  if(run.phase==='play') {
    moving=move(dx,dz)
    if(moving) gait+=.29
    if(game.input.pressed('ignite')) {
      if(near(-5)||near(5)) {
        if(near(-5)) run.west=true
        else run.east=true
        noticeLife=0
      } else if(!(run.west&&run.east)) flash('MOVE ONTO A LENS')
      else if(near(0,1.6)&&!run.calibrated) {
        run.calibrated=true
        flash('CALIBRATED')
      }
    }
    run.frames--
    if(run.calibrated) {
      door=Math.min(1,door+.05)
      if(near(0)) run.phase='won'
    }
    if(run.frames===0&&run.phase==='play') run.phase='lost'
  }
  if(game.input.pressed('save')) {
    try {
      game.save(run)
      flash('SAVED')
    } catch {
      flash('SAVE FAILED')
    }
  }
  display(moving&&run.phase==='play',moving&&run.phase==='play'?dx:0)
})
export function start() {
  try {
    const saved=game.load<Run>()
    if(saved) {
      if(!(Math.abs(saved.x)<=6.65 && Math.abs(saved.z)<=4.65 &&
        (Math.abs(saved.x)>=2.85||Math.abs(saved.z)>=.85) &&
        Number.isInteger(saved.frames) && saved.frames>=0 && saved.frames<=2700 &&
        typeof saved.west==='boolean' && typeof saved.east==='boolean' &&
        ['play','won','lost'].includes(saved.phase))) throw new Error('Invalid checkpoint')
      // Existing checkpoints predate the calibration step.
      run={...saved,calibrated:saved.calibrated===true&&saved.west&&saved.east}
      door=run.calibrated?1:0
      flash('RESTORED')
    }
  } catch {
    flash('LOAD FAILED')
  }
  display()
  game.start()
}
export function step() { game.step() }
export function draw() { game.render() }
