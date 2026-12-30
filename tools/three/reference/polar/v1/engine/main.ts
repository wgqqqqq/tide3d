import * as THREE from '@tide3d/three'
import {Game, audio, ui, Bloom} from '@tide3d/engine'
import {initial,step,type State} from './station'
import {landscape} from './sky'
import {facility} from './facility'
import {crew} from './crew'
import {instruments} from './instruments'

const renderer=new THREE.WebGLRenderer({antialias:true})
renderer.setPixelRatio(1)
renderer.setSize(1280,800)
renderer.shadowMap.enabled=true
Object.assign(renderer.domElement.style??{},{
  display:'block',position:'absolute',inset:'0',margin:'auto',
  width:'min(100vw, 160vh)',height:'min(100vh, 62.5vw)'
})
document.body.appendChild(renderer.domElement)

const scene=new THREE.Scene()
const camera=new THREE.PerspectiveCamera(48,1.6,.12,154)
const game=new Game({
  systems: [audio, ui],
  scene,camera,renderer,saveKey:'polar-garden-07-v1',
  keys:{KeyW:'up',KeyA:'left',KeyS:'down',KeyD:'right',KeyE:'interact',KeyP:'save',KeyR:'restart'}
})
game.postProcess=new Bloom({threshold:.85,strength:.56,radius:1.15})
const world=landscape(scene),plant=facility(scene),team=crew(scene,camera),hud=instruments(game)
game.audio.define('supply',{frequency:620,endFrequency:940,duration:.13,volume:.08})
game.audio.define('warning',{frequency:335,endFrequency:157,duration:.59})
game.audio.define('accept',{frequency:310,endFrequency:812,duration:.19})
game.audio.define('error',{frequency:166,endFrequency:95,duration:.12})
game.audio.define('win',{frequency:320,endFrequency:1140,duration:.76})
game.audio.define('loss',{frequency:245,endFrequency:48,duration:1.14})
const play=(key:string)=>{game.audio.play(key)}

let state=game.load<State>()??initial()
let restart=false,save=false,use=false
game.input.on('restart',()=>{restart=true})
game.input.on('interact',()=>{use=true})
game.input.on('save',()=>{save=true})

function sync(){
  world(state)
  plant(state)
  team(state)
  hud(state)
  scene.userData.trial={...state}
}
game.onTick(()=>{
  if(restart){
    state=initial()
    game.save(null)
    play('accept')
  } else {
    step(state,game.input.axis(),use,play)
    if(save&&state.outcome==='play') {
      state.message='进度已保存   ·   下次启动自动恢复'
      state.until=state.tick+108
      game.save(state)
      play('supply')
    }
  }
  save=false
  use=false
  restart=false
  sync()
})
sync()
game.start()
