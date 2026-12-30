import * as T from 'three/webgpu'

export const scene = new T.Scene()
export const camera = new T.OrthographicCamera(-10, 10, 6.25, -6.25, .1, 70)
export const renderer = new T.WebGPURenderer({ antialias: true })
renderer.setPixelRatio(1)
renderer.setSize(1280, 800)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
document.body.style.margin = '0'
document.body.appendChild(renderer.domElement)
camera.position.set(0, 20.35, 18)
camera.lookAt(0, .35, 0)
scene.add(camera)

const pi = Math.PI
const paint = (color: number, metalness = .34, roughness = .47) =>
    new T.MeshStandardMaterial({ color, roughness, metalness })
const lit = (color: number) => new T.MeshBasicMaterial({ color })
const dark = paint(0x172737), steel = paint(0x415971,.56), brass = paint(0xd78839,.53)
const enamel = paint(0xf6ebca,.14,.27), bolt = paint(0x95adbc,.61)
const warm = lit(0xffda81), mint = lit(0x7affde)
const group = (base: T.Object3D, x=0,y=0,z=0) => {
    const item = new T.Group()
    base.add(item)
    item.position.set(x,y,z)
    return item
}
function part(base:T.Object3D, shape:T.BufferGeometry, material:T.Material, x:number,y:number,z:number) {
    const m = new T.Mesh(shape,material)
    m.position.set(x,y,z)
    m.castShadow = m.receiveShadow = material instanceof T.MeshStandardMaterial
    base.add(m)
    return m
}
const cube = new T.BoxGeometry(), drum = new T.CylinderGeometry(1,1,1,40), ball = new T.SphereGeometry(1,24,14)
function scaled(base:T.Object3D, g:T.BufferGeometry,m:T.Material,x:number,y:number,z:number,a:number,b:number,c:number) {
    const mesh = part(base,g,m,x,y,z)
    mesh.scale.set(a,b,c)
    return mesh
}
const box = (b:T.Object3D,m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number) =>
    scaled(b,cube,m,x,y,z,w,h,d)
const disk = (b:T.Object3D,m:T.Material,x:number,y:number,z:number,r:number,h:number) =>
    scaled(b,drum,m,x,y,z,r,h,r)
const orb = (b:T.Object3D,m:T.Material,x:number,y:number,z:number,w:number,h:number,d:number) =>
    scaled(b,ball,m,x,y,z,w,h,d)
function ring(b:T.Object3D,m:T.Material,x:number,y:number,z:number,r:number,t:number) {
    const mesh=part(b,new T.TorusGeometry(r,t,8,64),m,x,y,z)
    mesh.rotation.x=pi/2
    return mesh
}
function surface(w:number,h:number) {
    const canvas=document.createElement('canvas')
    canvas.width=w
    canvas.height=h
    const c=canvas.getContext('2d')!
    const map=new T.CanvasTexture(canvas)
    map.colorSpace=T.SRGBColorSpace
    return {c,map}
}
function radial(c:CanvasRenderingContext2D,r:number,inside:string,outside:string) {
    const grad=c.createRadialGradient(r,r,0,r,r,r)
    grad.addColorStop(0,inside)
    grad.addColorStop(1,outside)
    c.fillStyle=grad
    c.fillRect(0,0,r*2,r*2)
}
const bg=surface(1280,800)
bg.c.scale(1.6,1)
radial(bg.c,400,'#294156','#0c1625')
scene.background=bg.map
const haze=surface(128,128)
const bloom=haze.c.createRadialGradient(64,64,0,64,64,64)
bloom.addColorStop(0,'#fff')
bloom.addColorStop(.29,'#ffffff86')
bloom.addColorStop(.68,'#ffffff1c')
bloom.addColorStop(1,'#ffffff00')
haze.c.fillStyle=bloom
haze.c.fillRect(0,0,128,128)
function halo(b:T.Object3D,x:number,y:number,z:number,size:number,color:number) {
    const sprite=new T.Sprite(new T.SpriteMaterial({
        map:haze.map,color,blending:T.AdditiveBlending,depthWrite:false,opacity:.52
    }))
    b.add(sprite)
    sprite.position.set(x,y,z)
    sprite.scale.setScalar(size)
    return sprite
}
scene.add(new T.HemisphereLight(0xeaf6ff,0x94afdb,1.36))
const sun = new T.DirectionalLight(0xffe4b7,2.37)
sun.position.set(-7,12,-6)
sun.castShadow=true
Object.assign(sun.shadow.camera,{left:-10,right:10,bottom:-10,top:10,near:.1,far:38})
sun.shadow.camera.updateProjectionMatrix()
sun.shadow.mapSize.set(2048,2048)
sun.shadow.normalBias=.023
sun.shadow.bias=-.00028
sun.shadow.radius=4
scene.add(sun)
const rim=new T.DirectionalLight(0x9bd5ff,1.28)
rim.position.set(6,4,3)
scene.add(rim)
function light(b:T.Object3D,x:number,y:number,z:number,color:number,power:number,reach:number) {
    const l=new T.PointLight(color,power,reach)
    l.position.set(x,y,z)
    b.add(l)
    return l
}

// Glazed panels, inlaid arrows and contact occlusion, painted in floor coordinates.
function deck() {
    const {c,map}=surface(2240,1600)
    c.scale(160,160)
    c.translate(7,5)
    c.fillStyle='#394e60'
    c.fillRect(-7,-5,14,10)
    for(let i=-7;i<7;i++)for(let j=-5;j<5;j++){
        c.fillStyle='#b7c9c7'
        c.fillRect(i+.007,j+.007,.986,.986)
        c.fillStyle=['#6d8793','#7b939e','#819aa6','#77909d'][(i*i+3*j*j+i+17)%4]!
        c.fillRect(i+.012,j+.017,.979,.975)
        for(const k of [.065,.935]){
            c.fillStyle='#4e6672'
            c.beginPath()
            c.arc(i+k,j+k,.016,0,pi*2)
            c.fill()
        }
    }
    let seed=417
    function grain(){
        seed=seed*16807%2147483647
        return seed/2147483647
    }
    for(let i=0;i<25000;i++){
        c.fillStyle=i%2?'#e8f4ff29':'#15263a22'
        c.fillRect(grain()*14-7,grain()*10-5,.014,.014)
    }
    c.strokeStyle='#dbdfc8'
    c.lineWidth=.045
    c.strokeRect(-6.75,-4.75,13.5,9.5)
    for(const s of [-1,1]){
        c.save()
        c.scale(s,1)
        c.beginPath()
        c.moveTo(1.1,3)
        c.lineTo(4.2,3)
        c.arcTo(5,3,5,2,.8)
        c.lineTo(5,-1.82)
        c.setLineDash([.13,.12])
        c.stroke()
        c.setLineDash([])
        for(const [x,z,a] of [[2,3,0],[3.65,3,0],[5,1.6,-pi/2],[5,0,-pi/2],[5,-1.25,-pi/2]] as const) {
            c.save()
            c.translate(x,z)
            c.rotate(a)
            c.lineWidth=.092
            c.beginPath()
            c.moveTo(-.09,-.19)
            c.lineTo(.08,0)
            c.lineTo(-.09,.19)
            c.stroke()
            c.restore()
        }
        c.restore()
        c.save()
        c.translate(5*s,-3)
        c.beginPath()
        c.arc(0,0,1.06,0,pi*2)
        c.lineWidth=.035
        c.stroke()
        c.restore()
    }
    c.save()
    c.shadowColor='#091324'
    c.shadowBlur=55
    c.fillStyle='#1c2c3d'
    c.fillRect(-2.5,-.5,5,1)
    c.lineWidth=.35
    c.strokeStyle='#172c3a'
    c.strokeRect(-7.15,-5.15,14.3,10.3)
    c.restore()
    map.anisotropy=4
    const material=new T.MeshStandardMaterial({map,roughness:.54,metalness:.18})
    part(scene,new T.PlaneGeometry(14,10),material,0,0,0).rotation.x=-pi/2
}
deck()
box(scene,dark,0,-.42,0,15.16,.78,11.15)
box(scene,steel,0,-.59,0,15.27,.16,11.24)
for(const s of [-1,1]){
    // Outer frame with exposed copper supply pipes and brass clamps
    box(scene,steel,s*7.26,.21,0,.52,.57,10.65)
    box(scene,dark,s*7.29,.49,0,.38,.05,10.56)
    for(const dx of [-.09,.09])
        disk(scene,brass,s*7.29+dx,.58,0,.073,10.25).rotation.x=pi/2
    for(const z of [-5.21,-2.4,0,2.4,5.21]){
        box(scene,dark,s*7.27,.33,z,.67,.74,.58)
        box(scene,bolt,s*7.27,.713,z,.58,.078,.4)
        box(scene,warm,s*7.27,.76,z,.29,.032,.11)
        halo(scene,s*7.27,.79,z,1.12,0xffbe60)
    }
    box(scene,steel,0,s<0?.34:.075,s*5.26,14,s<0?.84:.32,.52)
    box(scene,dark,0,s<0?.78:.25,s*5.27,14,.09,.29)
    for(let k=-6;k<=6;k+=2){
        box(scene,brass,k,s<0?.84:.31,s*5.27,.2,.12,.46)
        box(scene,bolt,k,-.33,s*5.59,1.67,.14,.08)
    }
    for(const h of [.27,.56])
        disk(scene,brass,s*4.12,h,-4.95,.084,5.72).rotation.z=pi/2
    for(const k of [2.4,4,6.28])
        box(scene,dark,k*s,.42,-4.91,.18,.77,.23)
    for(let i=0;i<9;i++)
        box(scene,dark,s*(3+i*.38),.365,5.27,.185,.027,.31).rotation.y=-s*.44
}
// Central transformer
box(scene,dark,0,.42,0,5,.84,1)
box(scene,steel,0,.84,0,4.92,.14,.98)
for(const s of [-1,1]){
    box(scene,brass,s*2.24,.49,0,.39,.98,1)
    for(const z of [-.32,.32])disk(scene,bolt,s*2.24,.994,z,.065,.04)
    box(scene,dark,s*1.27,.915,0,1.38,.045,.68)
    for(let i=0;i<9;i++)box(scene,bolt,s*(.68+.148*i),.96,0,.068,.095,.58)
    box(scene,brass,s*1.24,.54,.505,1.32,.08,.02)
    box(scene,warm,s*1.24,.35,.507,1.32,.045,.02)
}
disk(scene,dark,0,.929,0,.46,.065)
ring(scene,brass,0,.974,0,.35,.04)
box(scene,enamel,0,1,0,.31,.045,.31).rotation.y=pi/4

// Calibration reticle on the south side of the transformer
const dial=group(scene,0,0,1.6)
const dialInk=lit(0x91a2af)
disk(dial,dark,0,.035,0,.82,.07)
disk(dial,steel,0,.073,0,.72,.025)
ring(dial,brass,0,.075,0,.753,.032)
ring(dial,dialInk,0,.099,0,.572,.029)
ring(dial,dialInk,0,.101,0,.236,.023)
disk(dial,dialInk,0,.105,0,.071,.017)
const pointer=group(dial)
for(let i=0;i<4;i++){
    const arm=group(pointer)
    arm.rotation.y=i*pi/2
    box(arm,dialInk,0,.11,.447,.069,.028,.347)
}
const dialAura=halo(dial,0,.17,0,2.45,0xce92ff)
const dialLight=light(dial,0,.69,0,0xce92ff,0,3.2)

// The gate and its two independent power lines
const gate=group(scene,0,0,-4.58)
const seal=lit(0xffac5c)
const leaves:T.Group[]=[]
for(const s of [-1,1]){
    box(gate,dark,s*1.16,1,0,.43,2,.77)
    box(gate,enamel,s*1.18,1.02,.21,.31,1.68,.47)
    box(gate,brass,s*1.17,.27,.18,.53,.54,.68)
    const leaf=group(gate,s*.49,0,0)
    leaves.push(leaf)
    box(leaf,steel,0,.88,0,.97,1.76,.21)
    box(leaf,dark,0,.91,.12,.77,1.46,.08)
    for(const y of [.44,.87,1.3])
        box(leaf,seal,0,y,.18,.34,.095,.04).rotation.z=-s*.62
}
box(gate,dark,0,2.025,0,2.81,.42,.82)
box(gate,brass,0,2.26,0,2.67,.08,.67)
const sign=surface(384,100)
sign.c.fillStyle='#112332'
sign.c.fillRect(0,0,384,100)
sign.c.fillStyle='#ffefc9'
sign.c.font='bold 72px sans-serif'
sign.c.textAlign='center'
sign.c.fillText('E X I T',192,77)
part(gate,new T.PlaneGeometry(1.61,.42),new T.MeshBasicMaterial({map:sign.map}),0,2.345,.395).rotation.x=-.84
const exitLight=light(gate,0,1.24,1.26,0x44ffd6,0,4)
disk(scene,dark,0,.015,-3,1,.03)
disk(scene,steel,0,.033,-3,.87,.014)
const lock=group(scene,0,.065,-3)
ring(lock,bolt,0,0,0,.942,.025)
ring(lock,enamel,0,0,-.117,.185,.041)
box(lock,enamel,0,.04,.111,.53,.065,.36)
disk(lock,dark,0,.083,.075,.067,.02)
box(lock,dark,0,.083,.145,.056,.02,.134)
const portal=group(scene,0,.069,-3)
ring(portal,mint,0,0,0,.947,.035)
for(let j=0;j<2;j++) for(const s of [-1,1])
    box(portal,mint,s*.14,0,j*.36,.4,.035,.083).rotation.y=-s*.53

function station(s:number,color:number) {
    const b=group(scene,5*s,0,-3)
    const gem=paint(color,.34,.12)
    gem.emissive.setHex(color)
    const glow=lit(color)
    const wire=lit(0x38505e)
    box(scene,dark,s*2.95,.018,-3,4.04,.034,.21)
    box(scene,wire,s*2.95,.04,-3,4.04,.025,.072)
    box(gate,wire,s*1.15,2.27,.15,.27,.12,.4)
    disk(b,dark,0,.053,0,.94,.1)
    disk(b,steel,0,.116,0,.86,.055)
    disk(b,dark,0,.15,0,.54,.05)
    ring(b,brass,0,.14,0,.81,.042)
    ring(b,glow,0,.17,0,.6,.043)
    for(let i=0;i<12;i++){
        const spoke=group(b)
        spoke.rotation.y=i*pi/6
        box(spoke,i%3?bolt:glow,0,.155,.726,i%3?.05:.23,.032,.105)
    }
    const prism=group(b)
    const shard=new T.OctahedronGeometry(.46)
    part(prism,shard,gem,0,0,0).scale.y=1.43
    const edges=new T.LineSegments(new T.EdgesGeometry(shard),new T.LineBasicMaterial({color:0xfff6de}))
    edges.scale.y=1.43
    prism.add(edges)
    const aura=halo(b,0,1,0,2.31,color)
    const lamp=light(b,0,1,0,color,3.5,4.8)
    const sparks=Array.from({length:9},()=>orb(b,glow,0,0,0,.038,.064,.038))
    return (active:boolean,t:number,distance:number)=>{
        wire.color.setHex(active?color:0x394e5e)
        lamp.intensity=active?25+Math.sin(t*5)*3:distance<=1?8:4.4
        gem.emissiveIntensity=active?1.7:.22
        prism.rotation.y=s*t*(active?2.6:1.28)
        prism.position.y=(active?1.23:.94)+.084*Math.sin(t*3)
        prism.position.z=-.67*(1-T.MathUtils.smoothstep(distance,.48,1.38))
        aura.position.copy(prism.position)
        aura.material.opacity=(active?.88:.38)+.08*Math.sin(t*4)
        aura.scale.setScalar(active?3.9:2.7)
        sparks.forEach((spark,i)=>{
            spark.visible=active
            const a=t+i*2.4
            spark.position.set(Math.cos(a)*.72,(t+i*.37)%1.87+.2,Math.sin(a)*.72)
        })
    }
}
const westPad=station(-1,0x0ceff4),eastPad=station(1,0xff7425)

// Two-wheeled porcelain courier
const bot=group(scene)
const shell=group(bot,0,.45)
const red=paint(0xf33c23,.18,.23), glass=paint(0x081729,.46,.14)
const visor=group(shell,0,.49,0)
visor.rotation.x=-.52
orb(shell,red,0,0,0,.344,.298,.30)
orb(visor,enamel,0,0,0,.49,.398,.41)
orb(visor,glass,0,-.006,.173,.428,.329,.305)
const eyes:T.Mesh[]=[]
for(const s of [-1,1]){
    disk(shell,dark,s*.284,-.22,0,.22,.175).rotation.z=pi/2
    disk(shell,brass,s*.377,-.22,0,.114,.035).rotation.z=pi/2
    orb(shell,red,s*.455,.455,0,.105,.19,.184)
    eyes.push(orb(visor,mint,s*.136,.017,.465,.044,.093,.025))
}
disk(shell,brass,-.215,.897,-.08,.027,.26)
orb(shell,red,-.215,1.037,-.08,.088,.088,.088)
const shadow=part(bot,new T.PlaneGeometry(1.38,1.14),new T.MeshBasicMaterial({
    map:haze.map,color:0x01182a,transparent:true,opacity:.73,depthWrite:false
}),0,.014,0)
shadow.rotation.x=-pi/2

type Phase = 'play'|'won'|'lost'
type State = {x:number,z:number,west:boolean,east:boolean,calibrated:boolean,ticks:number,phase:Phase}
const fresh=():State=>({x:0,z:3,west:false,east:false,calibrated:false,ticks:2700,phase:'play'})
let game=fresh()
const key='prism-workshop'
const held=new Set<string>()
const inside=(x:number,z:number)=>Math.abs(x)<2.85 && Math.abs(z)<.85
const distance=(x:number)=>Math.hypot(game.x-x,game.z+3)
const near=(x:number)=>distance(x)<=1+1e-10
const dialDistance=()=>Math.hypot(game.x,game.z-dial.position.z)
const needsCalibration=()=>game.west&&game.east&&!game.calibrated
const canCalibrate=()=>needsCalibration()&&dialDistance()<=1+1e-10
let t=0, notice='', noticeUntil=0
function flash(message:string) {
    notice=message
    noticeUntil=t+1.8
}
function publish() {
    const {x,z,west,east,calibrated,ticks,phase}=game
    scene.userData.trial={x,z,west,east,calibrated,remaining:ticks/60,phase}
}
function load() {
    try {
        const raw=localStorage.getItem(key)
        if(!raw)return
        const data:State=JSON.parse(raw)
        if(Number.isFinite(data.x) && Number.isFinite(data.z) && Math.abs(data.x)<=6.65 &&
           Math.abs(data.z)<=4.65 && !inside(data.x,data.z) && typeof data.west==='boolean' &&
           typeof data.east==='boolean' && Number.isInteger(data.ticks) && data.ticks>=0 &&
           data.ticks<=2700 && ['play','won','lost'].includes(data.phase)){
            game={...data,calibrated:data.west&&data.east&&data.calibrated===true}
            flash('RESTORED')
        }
    } catch { flash('SAVE UNAVAILABLE') }
}
function down(event:KeyboardEvent) {
    const code=event.code
    if(!['ArrowRight','ArrowLeft','ArrowUp','ArrowDown','Space','KeyR','KeyP'].includes(code))return
    event.preventDefault()
    if(event.repeat || held.has(code))return
    held.add(code)
    if(code==='KeyR'){
        game=fresh()
        shell.rotation.y=0
        flash('RESET')
        try { localStorage.removeItem(key) } catch { flash('CLEAR FAILED') }
    } else if(code==='KeyP') {
        try{
            localStorage.setItem(key,JSON.stringify(game))
            flash('SAVED')
        } catch { flash('SAVE FAILED') }
    } else if(code==='Space' && game.phase==='play'){
        if(near(-5)) game.west=true
        if(near(5)) game.east=true
        if(canCalibrate()){
            game.calibrated=true
            flash('CALIBRATED  ·  EXIT OPEN')
        }
    }
    publish()
}
function move(){
    let dx=Number(held.has('ArrowRight'))-Number(held.has('ArrowLeft'))
    let dz=Number(held.has('ArrowDown'))-Number(held.has('ArrowUp'))
    const length=Math.hypot(dx,dz)
    if(!length)return
    shell.rotation.y=Math.atan2(dx,dz)
    dx*=4/60/length
    dz*=4/60/length
    const nx=T.MathUtils.clamp(game.x+dx,-6.65,6.65)
    game.x=inside(nx,game.z)?Math.sign(game.x)*2.85:nx
    const nz=T.MathUtils.clamp(game.z+dz,-4.65,4.65)
    game.z=inside(game.x,nz)?Math.sign(game.z)*.85:nz
}

export function step(){
    t+=1/60
    if(game.phase==='play'){
        move()
        game.ticks--
        if(game.calibrated&&near(0)) game.phase='won'
        else if(game.ticks===0)game.phase='lost'
    }
    publish()
}

// An unlit camera-space decal keeps the readout in the same render pass.
const {c,map}=surface(1280,800)
map.generateMipmaps=false
map.minFilter=T.LinearFilter
const overlay=part(camera,new T.PlaneGeometry(20,12.5),new T.MeshBasicMaterial({
    map,transparent:true,depthTest:false,depthWrite:false
}),0,0,-1)
overlay.renderOrder=100
const cream='#ffefd3', sky='#a7b7c8', teal='#4bede9', orange='#ff914a'
function label(str:string,x:number,y:number,size:number,color:string,align:CanvasTextAlign='left',weight=700) {
    c.font=weight+' '+size+'px Arial, sans-serif'
    c.textAlign=align
    c.textBaseline='middle'
    c.fillStyle=color
    c.fillText(str,x,y)
}
function rect(x:number,y:number,w:number,h:number,r:number,color:string) {
    c.beginPath()
    c.roundRect(x,y,w,h,r)
    c.fillStyle=color
    c.fill()
}
function keycap(key:string,x:number,w:number,y=754){
    rect(x,y-15,w,30,6,'#465969')
    rect(x+1,y-14,w-2,26,5,'#1a2a3a')
    label(key,x+w/2,y-1,14,cream,'center')
}
function crystal(x:number,y:number,color:string,active:boolean){
    c.beginPath()
    c.moveTo(x-10,y)
    c.lineTo(x,y-15)
    c.lineTo(x+10,y)
    c.lineTo(x,y+15)
    c.closePath()
    c.lineWidth=2
    c.strokeStyle=color
    c.stroke()
    if(active){
        c.fillStyle=color
        c.fill()
    }
}
let lastUI=''
function hud() {
    const {west,east,calibrated,ticks,phase}=game
    const flashText=t<noticeUntil?notice:''
    const prompt=(!west&&near(-5))||(!east&&near(5))
    const ready=needsCalibration()
    const atDial=canCalibrate()
    const seconds=Math.ceil(ticks/60)
    const status=[west,east,calibrated,seconds,phase,flashText,prompt,atDial].join('/')
    if(status===lastUI)return
    lastUI=status
    c.clearRect(0,0,1280,800)
    // Split-beam monogram
    for(let i=0;i<3;i++){
        c.beginPath()
        c.moveTo(42+i*13,56)
        c.lineTo(61+i*13,26)
        c.lineWidth=8
        c.strokeStyle=[teal,cream,orange][i]!
        c.stroke()
    }
    label('PRISM WORKS',108,43,26,cream,'left',900)
    const clockColor=seconds<10?'#ff614a':cream
    label('00 : '+String(seconds).padStart(2,'0'),640,37,34,clockColor,'center',800)
    for(let i=0;i<45;i++)rect(529+i*5,62,3,6,1,i<seconds?clockColor:'#354756')
    label(calibrated?'EXIT OPEN':ready?'CALIBRATE':'POWER',1077,44,15,ready?'#e7bdff':sky,'right')
    crystal(1109,43,teal,west)
    crystal(1140,43,orange,east)
    label((Number(west)+Number(east))+' / 2',1170,44,24,cream)
    keycap('←  ↑  ↓  →',142,100)
    label('Move',255,754,17,sky)
    keycap('SPACE',350,75)
    label(ready?'Calibrate':'Light prism',439,754,17,sky)
    keycap('P',584,32)
    label('Save',630,754,17,sky)
    keycap('R',718,32)
    label('Restart',763,754,17,sky)
    const goal=calibrated?'Reach the exit':ready?'Use the violet pad below the wall':'Light both prisms'
    label(flashText||goal,1137,754,18,flashText||calibrated?teal:ready?'#e7bdff':cream,'right')
    if(ready&&phase==='play'){
        rect(506,329,268,46,12,'#16102cf4')
        if(atDial){
            keycap('SPACE',527,76,352)
            label('Calibrate',625,352,19,'#e7bdff')
        } else {
            label('Calibration pad  ↓',640,352,19,'#e7bdff','center')
        }
    } else if(prompt&&phase==='play'){
        rect(506,386,268,48,12,'#0a1828ee')
        keycap('SPACE',527,76,410)
        label('Light prism',625,410,19,cream)
    }
    if(phase!=='play'){
        const won=phase==='won'
        rect(0,0,1280,800,0,'#00112544')
        rect(385,329,510,142,21,'#0b1928f7')
        label(won?'WORKSHOP ONLINE':'POWER LOST',640,380,34,won?teal:orange,'center',900)
        label('Press  R  to restart',640,430,18,cream,'center')
    }
    map.needsUpdate=true
}

export function draw(){
    const {x,z,west,east,phase,calibrated:unlocked}=game
    const ready=needsCalibration()
    const dialColor=unlocked?0x68ffdd:ready?0xce92ff:0x91a2af
    dialInk.color.setHex(dialColor)
    dialLight.color.setHex(dialColor)
    dialAura.material.color.setHex(dialColor)
    dialAura.visible=ready||unlocked
    dialLight.intensity=ready?6+Math.sin(t*5)*2:unlocked?3:0
    pointer.rotation.y=ready?t*1.48:0
    const padDist=Math.min(distance(-5),distance(5))
    const lift=.18*(1-T.MathUtils.smoothstep(padDist,.83,1.16))+.125*(1-T.MathUtils.smoothstep(dialDistance(),.7,1))
    bot.position.set(x,lift+.043*(1-T.MathUtils.smoothstep(distance(0),.9,1.2)),z)
    shell.position.y=.45+.021*Math.sin(t*5)
    for(const eye of eyes)eye.scale.y=t%3.55>3.42?.015:.093
    westPad(west,t,distance(-5))
    eastPad(east,t,distance(5))
    portal.visible=unlocked
    lock.visible=!unlocked
    seal.color.setHex(unlocked?0x68ffdd:0xffac5c)
    exitLight.intensity=unlocked?12+Math.sin(t*6)*3:0
    leaves.forEach(leaf=>leaf.visible=!unlocked)
    sun.intensity=phase==='lost'?.6:2.03+Number(west)*.34+Number(east)*.34
    hud()
    renderer.render(scene,camera)
}
export function start(){
    load()
    publish()
    window.addEventListener('keydown',down)
    window.addEventListener('keyup',e=>held.delete(e.code))
    window.addEventListener('blur',()=>held.clear())
    draw()
    let previous=performance.now(),debt=0
    void renderer.setAnimationLoop(now=>{
        debt+=Math.max(0,(now-previous)*.06)
        previous=now
        while(debt>=1){
            step()
            debt--
        }
        draw()
    })
}
