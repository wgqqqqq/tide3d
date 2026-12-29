export type Phase='ready'|'play'|'pause'|'win'|'loss'
export const zones = ['赤砂群岛','冰潮裂谷','紫电风暴']
export const duration=3600, shieldLife=105, recharge=480
export const maximum=6, quota=6
export const spacing=4.5
// C stabilised core, m mine, X double laser, B unstable core inside a laser
export const course:[number,string][]=[
  [180,'Cm.'],[360,'X.C'],[540,'.Cm'],[720,'Bm.'],[900,'mXC'],[1080,'.Cm'],
  [1240,'CXm'],[1390,'m.C'],[1540,'XB.'],[1690,'C.m'],[1840,'mXC'],[1990,'XCm'],[2140,'Bm.'],[2290,'mCX'],
  [2420,'XmC'],[2540,'mCX'],[2660,'CXm'],[2780,'mXB'],[2900,'XCm'],[3020,'CmX'],[3140,'XmC'],[3260,'mCX'],[3380,'BXm'],[3500,'mXC']
]
export function fresh(){
  return {phase:'ready' as Phase,tick:0,lane:0,position:0,drift:0,hp:maximum,cores:0,score:0,shield:0,cooldown:0,sector:1,hits:0,blocks:0,
    combo:0,notice:'',effect:'',age:99,saved:0,saveOk:false}
}
export type Run=ReturnType<typeof fresh>
const key='solstice.rift.pulsar.v1'
export function recover():Run{
  try{
    const read=JSON.parse(localStorage.getItem(key)??'null')
    if(read?.phase==='play'&&read.tick>0&&read.tick<duration&&read.hp>0)
      return {...fresh(),...read,phase:'pause',saved:0}
  }catch{}
  return fresh()
}
function reset(){
  try{localStorage.removeItem(key)}catch{}
}
let audio:AudioContext|undefined
export function wake(){
  try{
    audio??=new AudioContext()
    if(audio.state==='suspended') void audio.resume()
  }catch{}
}
function sound(from:number,to:number,length:number,type:OscillatorType='sine',vol=.069){
  if(!audio)return
  const osc=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime
  osc.type=type
  osc.frequency.setValueAtTime(from,t)
  osc.frequency.exponentialRampToValueAtTime(to,t+length)
  gain.gain.setValueAtTime(.001,t)
  gain.gain.linearRampToValueAtTime(vol,t+.009)
  gain.gain.exponentialRampToValueAtTime(.0001,t+length)
  osc.connect(gain).connect(audio.destination)
  osc.start(t); osc.stop(t+length)
}
export function next(r:Run){return course.find(w=>w[0]>r.tick)}
function resolve(r:Run,row:string){
  const cell=row[Math.round(r.position)+1]
  const dmg=cell==='m'?1:cell==='B'||cell==='X'?2:0
  const pickup=cell==='C'||cell==='B'
  if(dmg&&r.shield===0){
    r.hp=Math.max(0,r.hp-dmg);r.hits++;r.combo=0;r.age=0
    r.effect='hurt'; r.notice=(dmg===2?'光栅':'磁雷')+'  ·  耐久 −'+dmg
    sound(156,27,.52,'sawtooth',.135)
    return
  }
  let pts=0
  if(dmg){r.blocks++;pts+=250}
  if(pickup){
    r.cores++;r.combo++
    pts+=(cell==='B'?1000:500)+Math.min(5,r.combo-1)*50
  }else r.combo=0
  if(pts){
    r.age=0;r.score+=pts
    r.notice=(dmg?(pickup?'破栅取核':'护盾格挡'):'能量核')+'  +'+pts
    r.effect=dmg?'block':'core'
    sound(dmg?355:695,1650,.29,'triangle',.11)
  }
}
export function advance(r:Run,keys:Set<string>){
  if(keys.has('R')){reset();Object.assign(r,fresh());sound(370,160,.2);return}
  if(keys.has('G')){
    if(r.phase==='play'){r.phase='pause';sound(580,290,.14)}
    else if(r.phase==='ready'||r.phase==='pause'){r.phase='play';sound(120,670,.41,'triangle')}
    return
  }
  if(r.phase!=='play') return
  r.tick++;r.age++;r.sector=1+Math.min(2,Math.floor(r.tick/1200))
  r.score++; r.shield=Math.max(0,r.shield-1);r.cooldown=Math.max(0,r.cooldown-1);r.saved=Math.max(0,r.saved-1)
  const dir=Number(keys.has('D'))-Number(keys.has('A'))
  if(dir&&Math.abs(r.lane+dir)<=1){r.lane+=dir;sound(175,275,.13,'triangle')}
  const v=Math.max(-.073,Math.min(.073,(r.lane-r.position)*.23))
  r.drift+=(v-r.drift)*.23
  r.position+=v
  if(Math.abs(r.lane-r.position)<.003)r.position=r.lane
  if(keys.has('E')&&r.cooldown===0){
    r.shield=shieldLife;r.cooldown=recharge;sound(244,1190,.5,'sine')
  }
  const event=course.find(w=>w[0]===r.tick)
  if(event)resolve(r,event[1])
  const coming=next(r)
  if(coming&&coming[0]-r.tick===54&&'XmB'.includes(coming[1][1+r.lane])&&!r.shield)sound(410,280,.18,'square',.022)
  if(r.hp===0||r.tick>=duration){
    r.phase=r.hp>0&&r.cores>=quota?'win':'loss'
    if(r.phase==='win'){r.score+=300*r.hp;sound(260,1850,.84,'triangle',.15)}
    else sound(260,40,.82,'triangle',.15)
    reset()
  }else if(keys.has('P')){
    r.saved=95
    try{localStorage.setItem(key,JSON.stringify(r));r.saveOk=true;sound(580,750,.15)}
    catch{r.saveOk=false}
  }
}
