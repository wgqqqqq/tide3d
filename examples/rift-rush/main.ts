import * as T from '@tide3d/three'
import { Game, audio, ui } from '@tide3d/engine'
import { advance, fresh, type Run } from './race'
import { landscape, speed } from './canyon'
import { racing } from './racer'
import { display } from './hud'

const scene=new T.Scene()
const camera=new T.PerspectiveCamera(59,1.6,.17,640)
const game=new Game({ systems: [audio, ui], scene,camera,saveKey:'dune-run-07.v2',keys:{
  KeyG:'toggle',KeyR:'reset',KeyP:'store',KeyA:'west',KeyD:'east',KeyE:'shield'
}})
const renderer=game.renderer
const scenery=landscape(scene), pilot=racing(scene,camera), show=display(game)

const sounds:[string,number,number,number][]=[
  ['turn',320,110,.082],['arm',185,930,.31],['crash',126,32,.25],['burn',493,48,.29],
  ['sun',760,1560,.17],['steal',480,2100,.25],['guard',1450,560,.19],
  ['go',264,578,.17],['store',1170,1260,.11],['win',360,1730,.72],['loss',168,30,.8]
]
for(const [name,frequency,endFrequency,duration] of sounds)
  game.audio.define(name,{frequency,endFrequency,duration,volume:name==='turn'?.042:.12})
function sound(name:string){game.audio.play(name)}
let s:Run=fresh(), saved=0, restored=false
try {
  const old=game.load<Run>()
  if(old && old.phase==='play'){
    s=old;s.phase='pause';restored=true
  }
} catch { s=fresh() }
function present(){
  scene.userData.trial={...s}
  pilot(s)
  scenery(s.tick*speed,s.sector-1,camera)
  show(s,restored,saved>0)
}
function pressed(action:string){return game.input.pressed(action)}
game.afterPhysics(()=>{
  if(pressed('reset')){
    s=fresh()
    game.save(null)
    restored=false;saved=0
  }else if(pressed('toggle')){
    if(s.phase==='play')s.phase='pause'
    else if(s.phase==='pause'||s.phase==='ready'){
      s.phase='play';restored=false;sound('go')
    }
  }else if(s.phase==='play'){
    if(saved)saved--
    advance(s,Number(pressed('east'))-Number(pressed('west')),pressed('shield'),sound)
    if(s.phase!=='play') game.save(null)
    else if(pressed('store')){
      game.save({...s});saved=82;sound('store')
    }
  }else return
  present()
})
present()
game.start()
