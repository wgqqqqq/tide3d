import * as T from 'three'
import {recover,advance,next,wake,spacing} from './run'
import {world,point,yaw,pitch,speed} from './world'
import {objects} from './models'
import {overlay} from './hud'

const scene=new T.Scene()
const camera=new T.PerspectiveCamera(58,1.6,.095,600)
const renderer=new T.WebGLRenderer({antialias:true,alpha:false})
renderer.setSize(1280,800,false)
Object.assign(document.body.style,{margin:'0',overflow:'hidden',background:'#0e0e1a'})
Object.assign(renderer.domElement.style,{position:'fixed',top:'50%',left:'50%',transform:'translate(-50%,-50%)',width:'min(100vw,160vh)',height:'min(100vh,62.5vw)'})
document.body.appendChild(renderer.domElement)
scene.add(camera)

const run=recover()
const environment=world(scene,camera),vehicles=objects(scene),interfaceLayer=overlay(camera)
const pending=new Set<string>(),held=new Set<string>()
function letter(e:KeyboardEvent){return (e.code?.replace(/^Key/,'')||e.key||'').toUpperCase()}
window.addEventListener('keydown',e=>{
  const k=letter(e)
  if(!['A','D','G','E','R','P'].includes(k)||e.altKey||e.metaKey||e.ctrlKey)return
  e.preventDefault()
  if(!e.repeat&&!held.has(k)){
    held.add(k);pending.add(k);wake()
  }
})
window.addEventListener('keyup',e=>held.delete(letter(e)))
window.addEventListener('blur',()=>{held.clear();pending.clear()})
function publish(){
  scene.userData.trial={...run,next:next(run)??null}
}
function step(){
  advance(run,pending)
  pending.clear()
  publish()
}
function draw(){
  const s=run.tick*speed
  const pullback=1-T.MathUtils.smootherstep(run.tick,0,49)
  camera.fov=58-11*pullback
  camera.updateProjectionMatrix()
  const shake=run.effect==='hurt'?Math.max(0,1-run.age/21):0
  const pivot=point(s,run.position*spacing*.62,0)
  const offset=new T.Vector3(-5.05*pullback+shake*Math.sin(run.tick*14)*.19,4.61-1.08*pullback,8.27-1.2*pullback)
  offset.applyEuler(new T.Euler(pitch(s),yaw(s),0,'YXZ'))
  camera.position.copy(pivot).add(offset)
  camera.rotation.set(
    pitch(s)-.238+.048*pullback,
    yaw(s)-.381*pullback+run.position*.055*(1-pullback),
    -.036*pullback-run.drift*.34+shake*.03*Math.sin(run.tick*2),'YXZ'
  )
  environment(s);vehicles(run);interfaceLayer(run)
  renderer.render(scene,camera)
}
publish()
draw()
let lastTime:number|undefined,elapsed=0
renderer.setAnimationLoop((time:number)=>{
  if(lastTime!==undefined)elapsed+=Math.min(250,Math.max(0,time-lastTime))
  lastTime=time
  if(elapsed<1000/60)return
  while(elapsed>=1000/60){
    step();elapsed-=1000/60
  }
  draw()
})
