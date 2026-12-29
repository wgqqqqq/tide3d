import * as THREE from 'three'
import {advance,initial,use,dispatch,cancelDispatch,restore} from './model'
import {environment} from './visual'
import {setup} from './hud'

const renderer=new THREE.WebGLRenderer({antialias:true})
renderer.setPixelRatio(1)
renderer.setSize(1280,800)
const scene=new THREE.Scene()
const camera=new THREE.PerspectiveCamera(52,1.6,.1,170)
const renderStation=environment(scene,camera)
const hud=setup(renderer.domElement)
const saveKey='polar.glasshouse.03'
const held=new Set<string>()
let audio: AudioContext|undefined
function tone(frequency:number,duration=.16,volume=.06){
  if(!audio)return
  const oscillator=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime
  oscillator.type='sine'
  oscillator.frequency.setValueAtTime(frequency,t)
  oscillator.frequency.exponentialRampToValueAtTime(frequency*.72,t+duration)
  gain.gain.setValueAtTime(.0001,t)
  gain.gain.linearRampToValueAtTime(volume,t+.012)
  gain.gain.exponentialRampToValueAtTime(.0001,t+duration)
  oscillator.connect(gain).connect(audio.destination)
  oscillator.start(t)
  oscillator.stop(t+duration)
}
let s=initial(),message='',until=0
function notify(msg:string){message=msg;until=s.tick+142}
function observe(){scene.userData.trial={...s}}
try{
  const data=localStorage.getItem(saveKey)
  if(data){
    s=restore(data)
    notify(s.reserved?'已恢复抢修 · 按 X 可撤销':'已恢复上次值守')
  }
}catch{notify('未能读取本地存档')}
observe()
window.addEventListener('keydown',event=>{
  if(event.repeat||event.metaKey||event.ctrlKey||event.altKey)return
  if(!audio&&window.AudioContext)audio=new AudioContext()
  if(audio?.state==='suspended')void audio.resume()
  held.add(event.code)
  if(event.code==='KeyR'){
    s=initial()
    held.clear()
    until=0
    try{localStorage.removeItem(saveKey)}catch{notify('未能清除存档')}
    tone(510)
  }else if(s.outcome==='play'){
    if(event.code==='KeyE'){
      notify(use(s))
      tone(message.startsWith('需要')?190:730)
    }
    if(event.code==='KeyQ'||event.code==='KeyX'){
      const before=s.reserved
      notify(event.code==='KeyQ'?dispatch(s):cancelDispatch(s))
      tone(s.reserved===before?190:s.reserved?870:455)
    }
    if(event.code==='KeyP'){
      try{
        localStorage.setItem(saveKey,JSON.stringify(s))
        notify('值守进度已保存')
        tone(940)
      }catch{notify('本地存储不可用，未保存')}
    }
  }
  observe()
})
window.addEventListener('keyup',e=>held.delete(e.code))
window.addEventListener('blur',()=>held.clear())

function step(){
  if(s.outcome!=='play')return
  const stock=s.stock,storm=s.storm,heat=s.heat,repairs=s.repairs
  advance(s,held)
  if(s.repairs>repairs){
    notify('抢修完成 · 耐久已满 · 储热 +'+Math.min(20,100-heat).toFixed(1))
    tone(1040,.55)
  }
  if(s.stock>stock)tone(820)
  if(s.storm!==storm)tone(s.storm?142:610,.54)
  if(heat>=25&&s.heat<25)tone(180,.62)
  if(s.tick===10800||s.heat<=0)tone(s.heat>0?1000:100,.95)
  observe()
}
function draw(){
  renderStation(s)
  hud(s,camera,s.tick<until&&s.outcome==='play'?message:'')
  renderer.render(scene,camera)
}
let previous=-1,accumulator=0
draw()
renderer.setAnimationLoop((now:number)=>{
  if(previous>=0)accumulator+=Math.min(.25,(now-previous)/1000)
  previous=now
  while(accumulator>=1/60){
    step()
    accumulator-=1/60
  }
  draw()
})
