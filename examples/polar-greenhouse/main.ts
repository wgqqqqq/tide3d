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
  scene,camera,renderer,saveKey:'polar-garden-07-v2',
  keys:{KeyW:'up',KeyA:'left',KeyS:'down',KeyD:'right',KeyE:'interact',KeyP:'save',KeyR:'restart',
    KeyQ:'dispatch',KeyX:'cancel'}
})
game.postProcess=new Bloom({threshold:.85,strength:.56,radius:1.15})
const world=landscape(scene),plant=facility(scene),team=crew(scene,camera),hud=instruments(game)
game.audio.define('supply',{frequency:620,endFrequency:940,duration:.13,volume:.08})
game.audio.define('torch',{frequency:450,endFrequency:133,duration:.22,volume:.09})
game.audio.define('restored',{frequency:470,endFrequency:1460,duration:.38,volume:.12})
game.audio.define('refund',{frequency:740,endFrequency:410,duration:.16,volume:.1})
game.audio.define('warning',{frequency:335,endFrequency:157,duration:.59})
game.audio.define('accept',{frequency:310,endFrequency:812,duration:.19})
game.audio.define('error',{frequency:166,endFrequency:95,duration:.12})
game.audio.define('win',{frequency:320,endFrequency:1140,duration:.76})
game.audio.define('loss',{frequency:245,endFrequency:48,duration:1.14})
const play=(key:string)=>{game.audio.play(key)}

// First edition saves are flat. Supply defaults only for missing fields,
// keeping the original clock, worker, inventory and in-flight cargo intact.
let state:State={...initial(),...game.load<Partial<State>>()}
let restart=false,save=false,use=false
let dispatch=false,cancel=false
game.input.on('dispatch',()=>{dispatch=true})
game.input.on('cancel',()=>{cancel=true})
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
    const order=cancel?'cancel':dispatch?'dispatch':null
    step(state,game.input.axis(),use,order,play)
    if(save&&state.outcome==='play') {
      state.message='进度已保存   ·   下次启动自动恢复'
      state.until=state.tick+108
      game.save(state)
      play('supply')
    }
  }
  dispatch=false
  cancel=false
  save=false
  use=false
  restart=false
  sync()
})
sync()
game.start()
