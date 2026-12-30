import * as T from '@tide3d/three'
import { Bloom, Game, levels as levelsSystem, physics, audio, ui, ParticleEmitter, SkyDome, type Level, type SaveSnapshot } from '@tide3d/engine'
import { addBuildSite, addThirdPerson, type Building, type Placement } from '@tide3d/engine/kits'
import { cache, campKit, glade, group, ranger, workshop, wraith } from './art'
import { makeHud } from './hud'

const scene = new T.Scene()
const camera = new T.PerspectiveCamera(54, 16/9, .08, 104)
const keys = {
  KeyW:'up', KeyA:'left', KeyS:'down', KeyD:'right', KeyE:'interact', Space:'attack',
  Digit1:'hearth', Digit2:'lantern', Digit3:'fence', KeyF:'place', KeyQ:'rotate',
  KeyX:'salvage', KeyC:'center', KeyP:'pause', KeyK:'save', KeyL:'load', KeyR:'restart',
  ShiftLeft:'sprint', KeyB:'cancel', KeyJ:'strike', KeyH:'repair', KeyU:'stream',
}
const game = new Game({ systems: [levelsSystem, physics, audio, ui], scene,camera,keys,saveKey:'hearthwild-v2',panelInput:true,touch:true,look:true})
const sky = new SkyDome(scene,camera,{zenith:0x48add6,horizon:0xffecb9})
const fog = new T.FogExp2(0xbadac0,.026)
scene.fog = fog
const sun = new T.DirectionalLight(0xffdfaa,2.12)
sun.position.set(-12,20,-9)
sun.castShadow = true
Object.assign(sun.shadow.camera,{left:-22,right:22,top:22,bottom:-22,near:.1,far:67})
sun.shadow.camera.updateProjectionMatrix()
const fill = new T.HemisphereLight(0xfff6df,0x9ab48f,1.63)
scene.add(sun,fill)
game.postProcess = new Bloom({strength:.305,threshold:.87,radius:.88})

game.audio.define('wood',{frequency:271,endFrequency:91,volume:.13,duration:.132})
game.audio.define('amber',{frequency:836,endFrequency:1346,volume:.092,duration:.166})
game.audio.define('hammer',{frequency:125,endFrequency:451,volume:.17,duration:.22})
game.audio.define('swipe',{frequency:423,endFrequency:75,volume:.064,duration:.098})
game.audio.define('hurt',{frequency:155,endFrequency:47,volume:.185,duration:.278})
game.audio.define('zap',{frequency:923,endFrequency:279,volume:.054,duration:.093})
game.audio.define('cry',{frequency:258,endFrequency:52,volume:.108,duration:.705})
game.audio.define('light',{frequency:425,endFrequency:1221,volume:.128,duration:.536})
game.audio.define('deny',{frequency:146,endFrequency:113,volume:.107,duration:.137})

type Phase = 'ready'|'day'|'night'|'won'|'lost'|'paused'
type Tool = 'hearth'|'lantern'|'fence'
type Point = {x:number,z:number}
type Enemy = Point & {id:number,hp:number,boss:boolean,hit:number,bite:number}
type State = {
  phase:Phase, frame:number, hp:number, hearthHp:number, kills:number, upgrade:boolean, wave:number,
  nextId:number, enemies:Enemy[], harvest:number[], gatherCD:number, attackCD:number, damage:number,
  selection:Tool|null, turn:number,
}
type Save = {
  v:1,x:number,z:number,yaw:number,facing:number,campActive?:boolean,
  state:State & {fenceHP?:Record<string,number>, towerCD?:Record<string,number>},
}
const darkAt=36*60, dawnAt=86*60, spikeMax=36
const waves = [[36,2,0],[45,3,0],[54,4,0],[63,4,1],[72,5,1],[79,6,2]]
let slot:SaveSnapshot<Save> | undefined
let restore:Save | undefined
const dist = (a:Point,b:Point)=>Math.hypot(a.x-b.x,a.z-b.z)
const round = (n:number)=>Math.round(n*100)/100
const clamp = (n:number)=>Math.min(1,Math.max(0,n))
const locations = [
  [-1.65,8],[1.65,8],[-1.65,3],[1.65,3],[-1.65,-3],[1.65,-3],[-1.65,-8],[1.65,-8],
  [-8,8],[-10,5],[9,7],[10,4],[-8,-7],[-10,-4],[9,-8],[10,-5],[-6,1],[7,-1],
]

function play(level:Level<'physics' | 'ui'>) {
  const saved=restore
  restore=undefined
  const {fenceHP,towerCD,...state}:Save['state']=saved?.state ?? {
    phase:'ready', frame:0, hp:100, hearthHp:100, kills:0, upgrade:false, wave:0,
    nextId:1, enemies:[], harvest:locations.map(()=>0), gatherCD:0, attackCD:0, damage:0,
    selection:null, turn:0,
  }
  const piece=workshop(level)
  glade(level,piece)
  const hero=ranger(piece)
  const pos=hero.root.position
  pos.set(saved?.x??0,.9,saved?.z??10)
  hero.root.rotation.y=saved?.facing??Math.PI
  level.add(level.register('keeper',hero.root,['player']))
  const body=level.character(hero.root,{height:1.8,radius:.337,speed:5})
  const view=addThirdPerson(level, body,{distance:6.23,height:4.47,aimHeight:.02,lookAhead:2.37,
    heightRange:[2.4,6.25],yaw:saved?.yaw??0,sprintMultiplier:1.53,cameraRadius:.16})
  const nodes=locations.map(([x,z],i)=>{
    const wood=i%2===0
    const model=cache(piece,wood)
    model.root.position.set(x,0,z)
    model.stock.visible=state.harvest[i]===0
    level.add(level.register('cache-'+i,model.root,['resource']))
    const stump=group(level.root,x,.21,z)
    const collider=level.body(stump,{type:'static',size:[.62,.42,.62],queryLayer:2})
    return {x,z,i,kind:wood?'wood' as const:'amber' as const,model,collider}
  })
  const kit=campKit(piece)
  const site=addBuildSite(level, 'clearing',{
    pieces:{
      hearth:kit.hearth,
      lantern:{...kit.lantern,state:{cd:0}},
      fence:{...kit.fence,state:{hp:spikeMax},
        onSync(model,s) {model.scale.y=Number(s.hp)/spikeMax},
      },
    },
    grid:1,persist:true,active:saved?.campActive??true,
    blocked:p=>Math.abs(p.x)+p.width/2>13.25 || Math.abs(p.z)+p.depth/2>13.25 ||
      (Math.abs(p.x-pos.x)<p.width/2+.42 && Math.abs(p.z-pos.z)<p.depth/2+.42) ||
      nodes.some(n=>Math.abs(p.x-n.x)<p.width/2+.4 && Math.abs(p.z-n.z)<p.depth/2+.4),
  })
  // Import old saves once, ignoring entries for demolished buildings.
  for(const b of site.buildings) {
    if(b.key==='fence' && fenceHP?.[b.id]!==undefined) site.setState(b.id,{hp:fenceHP[b.id]})
    if(b.key==='lantern' && towerCD?.[b.id]!==undefined) site.setState(b.id,{cd:towerCD[b.id]})
  }
  function hearth() { return site.buildings.find(b=>b.key==='hearth') }
  function towers() { return site.buildings.filter(b=>b.key==='lantern') }
  function playing() {return site.active && (state.phase==='day'||state.phase==='night')}
  const hud=makeHud(level)
  const glow=level.own(new ParticleEmitter(level.root,{
    color:0xff9633,capacity:95,rate:0,lifetime:1.23,speed:.49,lift:1.48,gravity:-.836,size:.061,seed:9,
  }))
  const splash=level.own(new ParticleEmitter(level.root,{
    color:0xffd053,capacity:220,speed:3.57,lift:2.2,gravity:-8,lifetime:.557,size:.079,seed:47,
  }))
  const wisps=level.own(new ParticleEmitter(level.root,{
    color:0x71ffff,capacity:162,speed:2.63,lift:1.5,gravity:-4,lifetime:.557,size:.084,seed:35,
  }))
  const lamp=new T.PointLight(0xff762c,0,9)
  const playerLamp=new T.PointLight(0xffb753,0,5)
  level.add(lamp,playerLamp)
  const crown=group(level.root)
  piece(crown,'ring',-0xffb852,0,0,0,1.52,1.52,1.52,Math.PI/2)
  for(let i=0;i<6;i++) {
    piece(crown,'gem',-0xffeda0,Math.cos(i*1.047)*.75,.155,Math.sin(i*1.047)*.75,.135,.412,.135)
  }
  const swingRing=piece(level.root,'ring',-0x75eeee,0,.7,0,1,1,1,Math.PI/2)
  swingRing.visible=false
  const sparks=Array.from({length:29},(_,i)=>{
    const x=Math.sin(i*2.4)*12, z=Math.cos(i*7.37)*11
    return {x,z,m:piece(level.root,'gem',-0xffd762,x,1,z,.047,.079,.047)}
  })
  const beams=Array.from({length:8},()=> {
    const m=piece(level.root,'box',-0x79faff,0,0,0,.044,.044,1)
    m.visible=false
    return {m,life:0}
  })
  let beamCursor=0
  function shoot(tower:Building,enemy:Enemy) {
    const bolt=beams[beamCursor++%beams.length]
    const a=new T.Vector3(tower.x,2,tower.z), b=new T.Vector3(enemy.x,1,enemy.z)
    bolt.m.position.copy(a).lerp(b,.5)
    bolt.m.scale.z=a.distanceTo(b)
    bolt.m.lookAt(b)
    bolt.life=9
    bolt.m.visible=true
  }
  const critters=new Map<number,ReturnType<typeof wraith>>()
  function showEnemy(e:Enemy) {
    const creature=wraith(piece,e.boss)
    creature.root.position.set(e.x,1,e.z)
    level.add(creature.root)
    critters.set(e.id,creature)
  }
  for(const e of state.enemies) showEnemy(e)
  let toast=saved?'WATCH RESTORED':''
  let ttl=saved?88:0
  let preview:Placement|null=null
  let result=''
  let near:ReturnType<typeof resource>
  let nextSky=-1
  let rest=0
  function note(message:string,sound?:string,duration=82) {
    toast=message
    ttl=duration
    if(sound) game.audio.play(sound)
  }
  function start() {
    if(state.phase==='ready') state.phase='day'
  }
  function end(won:boolean,why:string) {
    result=why
    state.phase=won?'won':'lost'
    view.enabled=false
    state.selection=null
    site.hide()
    preview=null
    swingRing.visible=false
    game.audio.play(won?'light':'cry')
  }
  function resource() {
    const bodies=game.physics.overlapSphere([pos.x,.27,pos.z],2.81,{mask:1<<2})
    return nodes.filter(n=>state.harvest[n.i]===0 && bodies.includes(n.collider) && dist(n,pos)<=2.8)
      .sort((a,b)=>dist(a,pos)-dist(b,pos))[0] as typeof nodes[number]|undefined
  }
  function harvest() {
    if(state.gatherCD>0) return
    const n=resource()
    if(n) {
      const count=n.kind==='wood'?4:3
      state.gatherCD=18
      state.harvest[n.i]=32*60
      n.model.stock.visible=false
      site.inventory.grant({[n.kind]:count})
      const origin=new T.Vector3(n.x,.86,n.z)
      ;(n.kind==='wood'?wisps:splash).burst(origin,17)
      note('+'+count+' '+n.kind.toUpperCase(),n.kind,43)
      return
    }
  }
  function target():[number,number] {
    return [pos.x-3*Math.sin(view.yaw),pos.z-3*Math.cos(view.yaw)]
  }
  function cancel() {
    state.selection=null
    preview=null
    site.hide()
  }
  function updatePreview() {
    if(!state.selection) return
    if(state.selection==='hearth' && hearth()) {cancel();return}
    preview=site.preview(state.selection,target(),state.turn)
  }
  function place() {
    const key=state.selection
    if(!key) {note('SELECT 1 / 2 / 3 FIRST','deny');return}
    if(key==='hearth'&&hearth()) {cancel();return}
    const b=site.place(key,target(),state.turn)
    if(!b) {updatePreview();game.audio.play('deny');return}
    splash.burst(new T.Vector3(b.x,.72,b.z),31)
    note(key==='hearth'?'HEARTH LIT  /  STAND NEAR TO HEAL':key==='lantern'?'LANTERN READY  /  AUTO FIRE':'SPIKES READY  /  SHRED WRAITHS','hammer',92)
    cancel()
  }
  function nearest(spikes=false) {
    return site.mounted.filter(b=>spikes ? b.key==='fence' && dist(b,pos)<=4.25 : dist(b,pos)<4.25)
      .sort((a,b)=>dist(a,pos)-dist(b,pos))[0]
  }
  function hitSpikes(b:Building,amount:number) {
    const hp=Math.max(0,Number(b.state.hp)-amount)
    if(hp) site.setState(b.id,{hp})
    else site.remove(b.id)
    return hp
  }
  function tendSpikes(repair:boolean) {
    const b=nearest(true)
    if(!b) {note('MOVE CLOSER TO SPIKES','deny');return}
    if(repair) {
      site.setState(b.id,{hp:spikeMax})
      note('SPIKES AT FULL HEALTH','hammer')
    } else {
      const hp=hitSpikes(b,12)
      note(hp?'SPIKES  '+hp+'/'+spikeMax+' HP':'SPIKES DESTROYED  /  NO REFUND','swipe')
    }
  }
  function salvage() {
    const b=nearest()
    if(!b) {note('MOVE CLOSER TO DISMANTLE','deny');return}
    if(b.key==='hearth' && state.frame>=darkAt) {note('HEARTH LOCKED AT NIGHT','deny');return}
    if(b.key==='fence'&&state.hearthHp<100 && hearth() && dist(pos,hearth()!)<4) {
      site.remove(b.id)
      state.hearthHp=Math.min(100,state.hearthHp+32)
      note('SPIKES FED THE FIRE  +32','hammer')
    } else {
      site.remove(b.id,{refund:true})
      note('DISMANTLED  /  COST RETURNED','wood')
    }
  }
  for(const key of ['up','left','right','down','attack','interact']) level.onInput(key,start)
  for(const tool of ['hearth','lantern','fence'] as const) level.onInput(tool,()=>{
    start()
    if(!playing()) return
    if(tool==='hearth'&&hearth()) {note('ONLY ONE HEARTH','deny');return}
    if(state.selection===tool) {cancel();return}
    state.selection=tool
    state.turn=0
    updatePreview()
  })
  level.onInput('cancel',()=>{if(playing()) cancel()})
  level.onInput('rotate',()=>{if(playing()) state.turn=(state.turn+1)%4})
  level.onInput('place',()=>{if(playing()) place()})
  level.onInput('salvage',()=>{if(playing()) salvage()})
  level.onInput('strike',()=>{if(playing()) tendSpikes(false)})
  level.onInput('repair',()=>{if(playing()) tendSpikes(true)})
  level.onInput('stream',()=>{
    if(state.phase==='night') {note('CAMP LOCKED AT NIGHT','deny');return}
    if(state.phase!=='day') return
    site.setActive(!site.active)
    view.enabled=site.active
    if(!site.active) {
      cancel()
      lamp.intensity=0
      glow.clear()
      splash.clear()
    }
    note(site.active?'CAMP RESTORED':'CAMP UNLOADED  /  TIME PAUSED')
  })
  level.onInput('center',()=>{if(playing()) view.recenter()})
  level.onInput('pause',()=>{
    if(playing()) {state.phase='paused';view.enabled=false}
    else if(state.phase==='paused') {state.phase=state.frame>=darkAt?'night':'day';view.enabled=true}
  })
  level.onInput('save',()=>{
    if(state.phase!=='day' && state.phase!=='night' && state.phase!=='paused') return
    slot=game.save<Save>({v:1,x:pos.x,z:pos.z,yaw:view.yaw,facing:hero.root.rotation.y,campActive:site.active,state})
    note('WATCH SAVED  /  L TO RESTORE','amber')
  })
  level.onInput('load',()=>{
    const s=game.load<Save>(slot)
    if(!s || s.v!==1) {note('NO SAVED WATCH','deny');return}
    restore=s
    game.levels.go('glade')
  })
  level.onInput('restart',()=>{
    game.load({version:2,levels:{},data:null})
    restore=undefined
    game.levels.go('glade')
  })

  function spawn() {
    const wave=waves[state.wave]
    if(!wave||state.frame<wave[0]*60) return
    const [,count,bosses]=wave
    const center=hearth()??pos
    for(let i=0;i<count;i++) {
      const a=2*Math.PI*i/count+state.wave*2.27+.34
      const boss=i<bosses
      const enemy:Enemy={
        x:center.x*.45+Math.sin(a)*(12+i%2),z:center.z*.45-Math.cos(a)*(12+i%2),
        id:state.nextId++,hp:boss?30:8,boss,hit:0,bite:33,
      }
      state.enemies.push(enemy)
      showEnemy(enemy)
    }
    state.wave++
    note('WAVE '+state.wave+' / 6  -  '+(bosses?'DREADWINGS':'WRAITHS'),'cry',111)
  }
  function damage(e:Enemy,amount:number) {
    if(e.hp<=0) return
    e.hp-=amount
    e.hit=12
    const p=new T.Vector3(e.x,1,e.z)
    if(e.hp<=0) {
      state.kills++
      wisps.burst(p,23)
      critters.get(e.id)?.root.removeFromParent()
      critters.delete(e.id)
    } else splash.burst(p,6)
  }
  function combat() {
    const base=hearth()
    const guards=towers()
    for(const b of guards) {
      const cd=Number(b.state.cd)
      if(cd>0) {site.setState(b.id,{cd:cd-1});continue}
      const e=state.enemies.filter(e=>e.hp>0&&dist(b,e)<=8).sort((a,c)=>dist(a,b)-dist(c,b))[0]
      if(!e) continue
      shoot(b,e)
      damage(e,2)
      site.setState(b.id,{cd:53})
      game.audio.play('zap')
    }
    if(game.input.held('attack')&&state.attackCD===0) {
      state.attackCD=27
      let hit=false
      for(const e of state.enemies) {
        if(dist(e,pos)<4.15 && e.hp>0) {damage(e,state.upgrade?6:4);hit=true}
      }
      if(hit||state.frame%3===0) game.audio.play('swipe')
    }
    if(base && !state.upgrade && guards.length>=2 && state.kills>=3) {
      state.upgrade=true
      state.hearthHp=Math.min(100,state.hearthHp+25)
      splash.burst(new T.Vector3(base.x,2,base.z),64)
      note('SUN CROWN  /  AXE DAMAGE +50%','light',132)
    }
    for (const enemy of state.enemies) {
      if(enemy.hp<=0) continue
      const heroDist=dist(pos,enemy)
      const hunt=!base || (heroDist<3.65 && heroDist<dist(enemy,base))
      const goal=hunt?pos:base!
      const d=dist(goal,enemy)
      const barrier=site.buildings.find(b=>b.key==='fence' &&
        Math.abs(enemy.x-b.x)<=b.width/2+.46 && Math.abs(enemy.z-b.z)<=b.depth/2+.46)
      const creature=critters.get(enemy.id)!
      if(barrier || d<=(hunt?1.08:1.56)) {
        enemy.bite--
        if(enemy.bite<=0) {
          enemy.bite=enemy.boss?44:62
          const amount=enemy.boss?16:9
          if(barrier) {
            hitSpikes(barrier,amount)
            damage(enemy,7)
          } else {
            if(hunt) state.hp=Math.max(0,state.hp-amount)
            else state.hearthHp=Math.max(0,state.hearthHp-amount)
            state.damage=17
            game.audio.play('hurt')
            splash.burst(new T.Vector3(goal.x,1,goal.z),9)
          }
        }
      } else {
        const speed=(enemy.boss?2.66:2.47)/60
        enemy.x+=(goal.x-enemy.x)*speed/d
        enemy.z+=(goal.z-enemy.z)*speed/d
      }
      creature.root.position.set(enemy.x,enemy.boss?1.23:.88,enemy.z)
      creature.root.rotation.y=Math.atan2(goal.x-enemy.x,goal.z-enemy.z)
      creature.pose(state.frame/60+enemy.id,enemy.hit/12)
      enemy.hit=Math.max(0,enemy.hit-1)
    }
    state.enemies=state.enemies.filter(e=>e.hp>0)
    if(base && dist(base,pos)<4.3 && state.frame%60===0) state.hp=Math.min(100,state.hp+3)
    if(!base && state.frame>=darkAt && state.frame%30===0) state.hp=Math.max(0,state.hp-6)
    if(state.hp<=0) end(false,base?'THE KEEPER FELL':'NO FIRE AGAINST THE COLD')
    else if(state.hearthHp<=0) end(false,'THE HEARTH WENT DARK')
    else if(state.frame>=dawnAt) end(!!base&&state.upgrade,state.upgrade?'THE GROVE LIVES ON':'THE SUN CROWN WAS NOT LIT')
  }
  const dayColor=new T.Color(0xfff6df),nightColor=new T.Color(0x94b6ff)
  const warmSun=new T.Color(0xffdfaa),moon=new T.Color(0x8eafff)
  const duskFog=new T.Color(0xbadac0),nightFog=new T.Color(0x283361)
  const noon=new T.Color(0x48add6),dusk=new T.Color(0x171543)
  const haze=new T.Color(0xffecb9),sunset=new T.Color(0x6b5194)
  function animate() {
    const t=state.frame/60+rest
    const night=clamp((state.frame/60-24)/12)*clamp((86-state.frame/60)/5)
    const shade=Math.round(night*45)/45
    if(nextSky!==shade) {
      nextSky=shade
      sun.color.copy(warmSun).lerp(moon,shade)
      sun.intensity=2.12-1.34*shade
      fill.color.copy(dayColor).lerp(nightColor,shade)
      fill.groundColor.setHex(0x9ab48f).lerp(nightFog,shade)
      fill.intensity=1.63-.68*shade
      fog.color.copy(duskFog).lerp(nightFog,shade)
      fog.density=.026+.011*shade
      sky.setColors(noon.clone().lerp(dusk,shade),haze.clone().lerp(sunset,shade))
    }
    sky.update(camera)
    const base=site.active?hearth():undefined
    crown.visible=!!base&&state.upgrade
    lamp.intensity=base?(12+night*17+Math.sin(t*19)*1.33):0
    glow.rate=base?23:0
    if(base) {
      lamp.position.set(base.x,1.62,base.z)
      glow.position.set(base.x,1.26,base.z)
      crown.position.set(base.x,2.166+.12*Math.sin(t*3),base.z)
      crown.rotation.y=t*1.8
    }
    playerLamp.position.copy(pos)
    playerLamp.position.y+=.91
    playerLamp.position.z+=.49
    playerLamp.intensity=2+night*6
    const swing=state.attackCD>9?(state.attackCD-9)/18:0
    const chop=state.gatherCD>0?state.gatherCD/18:0
    hero.pose(t,view.moving&&playing(),Math.sin(Math.PI*Math.max(swing,chop)),state.damage/17)
    swingRing.visible=swing>.165
    swingRing.position.set(pos.x,.78,pos.z)
    const radius=1+(1-swing)*8.41
    swingRing.scale.set(radius,radius,.54)
    for(const bolt of beams) {
      if(bolt.life>0 && --bolt.life===0) bolt.m.visible=false
    }
    for(const n of nodes) {
      n.model.mark.position.y=1.46+.1*Math.sin(t*3+n.i)
      n.model.mark.rotation.y=t*2
    }
    for(const s of sparks) {
      s.m.position.set(s.x+Math.cos(t+s.z)*.54,1.25+Math.sin(t*.95+s.x),s.z+.34*Math.sin(t*.7))
    }
    glow.update(1/60)
    wisps.update(1/60)
    splash.update(1/60)
  }

  function objective() {
    if(result) return result
    if(!site.active) return 'CAMP OFFLINE  /  U TO RESUME'
    if(state.phase==='ready') return 'WALK NORTH + HOLD E TO GATHER'
    if(!hearth()) return site.inventory.has({wood:4,amber:2})?
      '1 HEARTH  /  F PLACE':'HOLD E NEAR LOGS AND CRYSTALS'
    if(state.upgrade) return 'KEEP THE FIRE ALIVE UNTIL DAWN'
    if(towers().length<2) return 'BUILD TWO LANTERNS  '+towers().length+'/2'
    if(state.phase==='day') return 'NIGHTFALL  /  HUNT 3 WRAITHS'
    return 'SLAY WRAITHS  '+Math.min(3,state.kills)+'/3'
  }
  function draw() {
    const base=hearth()
    hud({
      phase:state.phase, objective:objective(), seconds:Math.ceil(((state.frame<darkAt?darkAt:dawnAt)-state.frame)/60),
      hp:state.hp, hearthHp:base?state.hearthHp:0, wood:site.inventory.count('wood'),amber:site.inventory.count('amber'),
      selection:state.selection, preview, buildings:site.mounted, enemies:state.enemies,
      wave:state.wave,kills:state.kills, upgrade:state.upgrade, pos,yaw:view.yaw,
      nodes:nodes.filter(n=>state.harvest[n.i]===0),hurt:state.damage>9,
      toast:ttl>0?toast:'',near:near?.kind??'',
    })
  }
  level.inspect('run',()=>({
    phase:state.phase,time:round(state.frame/60),frame:state.frame,x:round(pos.x),y:round(pos.y),z:round(pos.z),
    yaw:round(view.yaw),hp:state.hp,hearthHp:hearth()?state.hearthHp:0,campActive:site.active,
    resources:{wood:site.inventory.count('wood'),amber:site.inventory.count('amber')},
    nodes:nodes.map(n=>({kind:n.kind,x:n.x,z:n.z,ready:!state.harvest[n.i],respawn:round(state.harvest[n.i]/60)})),
    buildings:site.buildings.map(b=>({key:b.key,x:b.x,z:b.z,id:b.id,turn:b.turn,
      hp:b.key==='hearth'?state.hearthHp:b.key==='fence'?b.state.hp:null})),
    enemies:state.enemies.map(e=>({id:e.id,x:round(e.x),z:round(e.z),hp:e.hp,boss:e.boss})),
    preview,selection:state.selection,kills:state.kills,upgrade:state.upgrade,wave:state.wave,
    objective:objective(),feedback:ttl>0?toast:'',near:near?.kind??null,
    controls:{...keys,drag:'look',goal:'Gather while walking north. Place hearth and two lanterns. Kill 3 and survive until 86s.',
      attack:'Hold Space within 4m',interact:'Hold E within 2.8m',place:'Select 1/2/3 then F 3m ahead of camera'},
  }))
  level.onReady(()=>{near=resource();draw()})
  level.onTick(()=>{
    if(state.phase==='ready') {
      rest+=1/60
      if(ttl>0) ttl--
      animate()
      draw()
      return
    }
    if(!playing()) {draw();return}
    state.frame++
    if(state.frame>=darkAt) state.phase='night'
    if(ttl>0) ttl--
    if(state.gatherCD>0) state.gatherCD--
    if(state.attackCD>0) state.attackCD--
    if(state.damage>0) state.damage--
    for(const n of nodes) {
      if(state.harvest[n.i]>0 && --state.harvest[n.i]===0) n.model.stock.visible=true
    }
    view.update({sprint:game.input.held('sprint')})
    if(game.input.held('interact')) harvest()
    if(state.frame%6===0) near=resource()
    updatePreview()
    spawn()
    combat()
    animate()
    draw()
  })
  if(state.phase==='paused'||!site.active) view.enabled=false
  updatePreview()
  animate()
  draw()
}
game.levels.add('glade',play)
game.levels.go('glade')
game.start()
