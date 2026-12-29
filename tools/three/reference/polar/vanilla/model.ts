export const stations = [
  {name:'蓄热器', x:-6.4, z:0, r:2},
  {name:'采矿机', x: 6.4, z:0, r:2},
  {name:'温室', x:0, z:-7.4, r:4.15}
]
export const endTick = 180 * 60
export const fronts = [[22,49],[76,108],[135,174]]
// A dispatch reserves its own cell, separately from any ordinary drone cargo.
const dispatchDefaults={
  reserved:0 as 0|1,
  repairs:0,
  emergency:'idle' as 'idle'|'queued'|'active'
}
export const weldTicks=360
export const repairSite={x:-4.72,z:.92}
export function initial(){
  return {
    tick:0,x:0,z:0,heading:Math.PI,stride:0,walking:false,
    heat:80,storm:false,heater:false,mine:false,stock:2,
    wear:0,boost:false,production:0,ready:0,cache:2,
    bot:'待命',bx:2.25,bz:-3.3,cargo:0,job:0,
    ...dispatchDefaults,
    outcome:'play' as 'win'|'loss'|'play'
  }
}
export type State = ReturnType<typeof initial>
// Migrate only the three new fields. Never recalculate a payload or debit on load.
export function restore(data:string):State{
  const raw=JSON.parse(data)
  if(!raw||typeof raw!=='object')throw new Error('无效存档')
  if(!('emergency' in raw))Object.assign(raw,dispatchDefaults)
  const defaults=initial()
  for(const key of Object.keys(defaults) as (keyof State)[]){
    if(typeof raw[key]!==typeof defaults[key])throw new Error('存档字段缺失')
  }
  if(!['idle','queued','active'].includes(raw.emergency)||
     raw.reserved!==(raw.emergency==='idle'?0:1))throw new Error('抢修状态异常')
  return raw as State
}
function available(s:State){
  return s.bot==='待命'||s.bot==='返航'
}
function startDispatch(s:State){
  s.emergency='active'
  s.bot='前往抢修'
}
export function dispatch(s:State){
  if(!s.heater||!s.mine)return '先启用蓄热器与采矿机'
  if(s.emergency!=='idle')return '已有抢修任务 · 按 X 可撤销'
  if(s.stock<1)return '库存不足 · 抢修需要 1 枚电池'
  s.stock--
  s.reserved=1
  if(available(s)){
    startDispatch(s)
    return '抢修出发 · 已预留 1 枚电池'
  }
  s.emergency='queued'
  return '抢修排队 · 完成当前任务后出发'
}
export function cancelDispatch(s:State){
  if(s.emergency==='idle')return '没有可撤销的抢修'
  if(s.emergency==='active'){
    s.bot='返航'
    s.job=0
  }
  s.stock+=s.reserved
  s.reserved=0
  s.emergency='idle'
  return '抢修撤销 · 已退回 1 枚电池'
}
export const clamp = (v:number,a:number,b:number)=>Math.max(a,Math.min(b,v))
export function near(s:State){
  return stations.findIndex(a=>Math.hypot(a.x-s.x,a.z-s.z)<a.r+1.35)
}
export function rate(s:State){
  const cost=s.storm?(s.tick>=135*60?2.1:1.55):.55
  return (s.heater && s.wear<100?0.88:0) - cost - (s.boost?.24:0)
}
export function use(s:State){
  switch(near(s)){
    case 0:
      if(!s.heater){
        if(s.stock<2)return '需要 2 枚电池'
        s.heater=true
        s.stock-=2
        return '蓄热器上线 · 机器人将自动维护'
      }
      if(s.bot==='前往维修'||s.bot==='检修中')return '维修任务已派出'
      if(s.wear<10)return '设备完好'
      if(!s.stock)return '需要 1 枚电池'
      s.stock--
      s.wear=0
      return '已更换热芯'
    case 1:
      if(!s.mine){
        if(s.stock<2)return '需要 2 枚电池'
        s.mine=true
        s.stock-=2
        return '采矿机上线 · 机器人将自动取货'
      }
      s.boost=!s.boost
      return s.boost?'超频开启 · 产能翻倍，供暖降低':'常规供电 · 供暖优先'
    case 2:
      if(!s.heater&&!s.mine)return '请先用首批电池启动一台设备'
      if(!s.stock)return '需要 1 枚电池'
      if(s.heat>=99)return '温室储热已满'
      s.stock--
      s.heat=Math.min(100,s.heat+20)
      return '紧急供暖 · 储热 +20'
    default: return '靠近设备后按 E'
  }
}
function walk(s:State, keys:Set<string>){
  const dx=+keys.has('KeyD')- +keys.has('KeyA')
  const dz=+keys.has('KeyS')- +keys.has('KeyW')
  const l=Math.hypot(dx,dz)
  s.walking=!!l
  if(!l)return
  s.heading=Math.atan2(dx,dz)
  s.stride+=0.24
  s.x=clamp(s.x+dx*4.8/(60*l),-13,13)
  s.z=clamp(s.z+dz*4.8/(60*l),-13,7)
  for(const a of stations){
    const x=s.x-a.x,z=s.z-a.z,d=Math.hypot(x,z)
    if(d<a.r){
      s.x=a.x+x*a.r/d
      s.z=a.z+z*a.r/d
    }
  }
}
// A drone can fly over rocks, but collection, transit and repairs each take time.
function drone(s:State){
  const go=(x:number,z:number)=>{
    const dx=x-s.bx,dz=z-s.bz,d=Math.hypot(dx,dz)
    if(d<=.04){s.bx=x;s.bz=z;return true}
    s.bx+=.04*dx/d
    s.bz+=.04*dz/d
    return false
  }
  const repair=s.heater && s.wear>=68 && s.stock>0
  const collect=s.mine && s.ready>0 && s.stock<6
  if(available(s)){
    if(s.emergency==='queued')startDispatch(s)
    else if(repair){
      s.stock--
      s.bot='前往维修'
      s.cargo=1
    }else if(collect)s.bot='前往矿机'
    else if(s.heater&&!s.mine&&s.cache>0)s.bot='前往储备舱'
    else s.bot=go(2.25,-3.3)?'待命':'返航'
    return
  }
  switch(s.bot){
    case '前往抢修':
      if(go(repairSite.x,repairSite.z)){
        s.bot='焊接热芯'
        s.job=weldTicks
      }
      break
    case '焊接热芯':
      if(--s.job===0){
        s.reserved=0
        s.emergency='idle'
        s.repairs++
        s.wear=0
        s.heat=Math.min(100,s.heat+20)
        s.bot='返航'
      }
      break
    case '前往储备舱':
      if(go(10,-6)){s.bot='开采储备';s.job=18*60}
      break
    case '开采储备':
      if(--s.job===0){
        s.cargo=s.cache
        s.cache=0
        s.bot='运送入库'
      }
      break
    case '前往矿机':
      if(go(5.2,-1.65)){s.bot='装货中';s.job=90}
      break
    case '装货中':
      if(--s.job===0){
        s.cargo=s.ready
        s.ready=0
        s.bot='运送入库'
      }
      break
    case '运送入库':
      if(go(2.25,-3.3)){
        s.stock+=s.cargo
        s.cargo=0
        s.bot='待命'
      }
      break
    case '前往维修':
      if(go(-5.2,-1.65)){s.bot='检修中';s.job=240}
      break
    case '检修中':
      if(--s.job===0){
        s.cargo=0
        s.wear=0
        s.bot='返航'
      }
      break
  }
}
export function advance(s:State,keys:Set<string>){
  if(s.outcome!=='play')return
  walk(s,keys)
  s.tick++
  const t=s.tick/60
  s.storm=fronts.some(([a,b])=>a<=t&&t<b)
  if(s.mine && s.ready<3){
    s.production+=s.boost?2:1
    if(s.production>=660){
      s.production-=660
      s.ready++
    }
  }
  if(s.heater)s.wear=Math.min(100,s.wear+2.1/60)
  drone(s)
  s.heat=clamp(s.heat+rate(s)/60,0,100)
  if(s.heat<=0)s.outcome='loss'
  else if(s.tick>=endTick)s.outcome='win'
  if(s.outcome!=='play'&&s.reserved)cancelDispatch(s)
}
