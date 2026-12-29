export const night = 180 * 60
export const fronts = [[30, 51], [80,106], [132,172]]
export const home = [-1.8, -2.95]
export const stations = [
  {x:-5.65, z:1, r:1.53}, {x:5.65, z:1, r:1.53}, {x:0,z:-7.1,r:4.5},
]
export type Job = 'idle'|'collect'|'deliver'|'rescue'|'repair'|'weld'|'return'|'dispatch'|'overhaul'
export type Order = 'dispatch'|'cancel'|null
export const overhaulTicks=6*60
export const overhaulHeat=22
export function initial() {
  return {
    tick:0, x:0,z:1, angle:Math.PI, stride:0, moving:false,
    stock:3,cargo:0,heat:80,storm:false, heater:false,mine:false,
    integrity:0, produced:0, bin:0, cycle:0, assisted:false, cache:false, boosts:0,
    emergency:'idle' as 'idle'|'queued'|'active',
    reserved:0 as 0|1, repairs:0, focus:0, lastRepair:-600,
    bot:'idle' as Job, bx:home[0],bz:home[1],work:0,
    outcome:'play' as 'play'|'win'|'loss',
    message:'',until:0
  }
}
export type State = ReturnType<typeof initial>
export type Sound = (key:string)=>void

function notice(s:State,message:string, play:Sound, key='accept'){
  s.message=message
  s.until=s.tick+126
  play(key)
}

export function near(s:State) {
  return stations.findIndex(b=>Math.hypot(s.x-b.x,s.z-b.z) < b.r+1.28)
}
function move(s:State,[dx,dz]:number[]) {
  s.moving=!!(dx||dz)
  if(!s.moving) return
  s.angle=Math.atan2(dx,dz)
  s.stride+=.21
  s.x=Math.max(-8.7,Math.min(8.7,s.x+dx/15))
  s.z=Math.max(-4.4,Math.min(4.6,s.z+dz/15))
  for(const b of stations) {
    const x=s.x-b.x,z=s.z-b.z
    const d=Math.hypot(x,z)
    if(d<b.r) {
      s.x=b.x+x*b.r/d
      s.z=b.z+z*b.r/d
    }
  }
}

function interact(s:State,play:Sound) {
  const device=near(s)
  const reject=(msg:string)=>notice(s,msg,play,'error')
  if(device<0) return reject('请靠近设备再操作')
  if(device===0&&!s.heater || device===1&&!s.mine) {
    if(s.stock<3) return reject('启动需要 3 节电池，等待运输')
    s.stock-=3
    if(device===0) {
      s.heater=true
      s.integrity=100
      notice(s,'供热恢复   ·   寒潮会加速损耗',play)
    } else {
      s.mine=true
      notice(s,'钻头启动   ·   首批 3 节即将出井',play)
    }
  } else if(device===1) {
    if(s.assisted) return reject('本轮已排冰，等待出井')
    if(s.cycle>300) {
      s.assisted=true
      s.cycle-=300
      notice(s,'手动排冰   ·   提前 5 秒出井',play)
    } else reject('钻头正在出料')
  } else {
    const price=device===0 ? 1 : 2
    if(s.stock<price) return reject('电池不足，等待运输')
    if(s.heat>94) return reject('蓄热接近上限')
    s.stock-=price
    s.heat=Math.min(100,s.heat+price*14)
    s.boosts++
    notice(s,device===0?'应急供暖   +14':'温室热泵   +28',play)
  }
}

// Orders never touch cargo. A queued order can coexist with an ordinary
// delivery or welding job, including on the save/load boundary.
function dispatch(s:State,play:Sound) {
  if(s.emergency!=='idle') return notice(s,'已有抢修任务   ·   按 X 撤销',play,'error')
  if(!s.mine||!s.heater) return notice(s,'抢修需要先启用采矿机和蓄热器',play,'error')
  if(s.stock<1) return notice(s,'抢修需要 1 节可用电池',play,'error')
  s.stock--
  s.reserved=1
  s.emergency='queued'
  notice(s,s.bot==='idle'?'抢修已派出   ·   锁定 1 节':'抢修已排队   ·   锁定 1 节',play)
}

function refund(s:State) {
  // The normal job owns its own timer and destination until dispatch.
  if(s.emergency==='active') {
    s.bot='return'
    s.work=0
  }
  s.stock+=s.reserved
  s.reserved=0
  s.emergency='idle'
}

function cancel(s:State,play:Sound) {
  if(s.emergency==='idle') return notice(s,'当前没有可撤销的抢修',play,'error')
  refund(s)
  notice(s,'抢修已撤销   ·   退还 1 节电池',play,'refund')
}

function complete(s:State,play:Sound) {
  const added=Math.min(overhaulHeat,100-s.heat)
  s.heat+=added
  s.integrity=100
  s.reserved=0
  s.repairs++
  s.lastRepair=s.tick
  s.bot='return'
  s.emergency='idle'
  notice(s,'抢修完成   ·   耐久已满   ·   蓄热 +'+Math.round(added),play,'restored')
}

// Normal jobs transfer batteries at their two endpoints. Emergency flights
// leave the same depot but carry the already debited reserve.
function drone(s:State,play:Sound) {
  function fly(x:number,z:number) {
    const dx=x-s.bx,dz=z-s.bz, length=Math.hypot(dx,dz)
    const speed=s.storm?.032:.045
    const scale=speed/Math.max(speed,length)
    s.bx+=dx*scale
    s.bz+=dz*scale
    return length<=speed
  }
  function atDepot() {
    if(s.emergency==='queued') {
      s.emergency='active'
      s.bot='dispatch'
    } else s.bot='idle'
  }
  switch(s.bot) {
    case 'idle':
      if(s.emergency==='queued') atDepot()
      else if(s.heater&&s.integrity<=60&&s.stock>0&&(s.mine||s.stock>3||s.integrity<25)){
        s.bot='repair'
        s.cargo=1
        s.stock--
      } else if(s.bin) s.bot='collect'
      else if(!s.mine&&!s.cache&&s.heater&&s.tick>=52*60) s.bot='rescue'
      break
    case 'collect':
      if(fly(4.05,.5)){
        s.cargo=Math.min(3,s.bin)
        s.bin-=s.cargo
        s.bot='deliver'
      }
      break
    case 'rescue':
      if(fly(-9.5,-10)) {
        s.cache=true
        s.cargo=3
        s.bot='deliver'
      }
      break
    case 'deliver':
    case 'return':
      if(fly(home[0],home[1])) {
        if(s.cargo) play('supply')
        s.stock+=s.cargo
        s.cargo=0
        atDepot()
      }
      break
    case 'dispatch':
      if(fly(-4,.5)) {
        s.bot='overhaul'
        s.work=overhaulTicks
        play('torch')
      }
      break
    case 'overhaul':
      if(--s.work===0) complete(s,play)
      break
    case 'repair':
      if(fly(-4,.5)){
        s.bot='weld'
        s.work=210
      }
      break
    case 'weld':
      if(--s.work===0) {
        s.integrity=Math.min(100,s.integrity+48)
        s.bot='return'
        s.cargo=0
        play('supply')
      }
  }
}

export function step(s:State,axis:number[],use:boolean,order:Order,play:Sound) {
  if(s.outcome!=='play') return
  s.tick++
  const cold=fronts.some(([a,b])=>s.tick>=60*a&&s.tick<60*b)
  if(cold&&!s.storm) play('warning')
  s.storm=cold
  move(s,axis)
  if(order==='cancel') cancel(s,play)
  else if(order==='dispatch') dispatch(s,play)
  else if(use) interact(s,play)
  if(s.mine && --s.cycle<=0){
    if(s.produced>0) s.bin+=s.produced===1?3:2
    s.cycle=60*(s.produced===0?12:18)
    s.assisted=false
    s.produced++
  }
  if(s.heater) s.integrity=Math.max(0,s.integrity-(cold?1.6:.46)/60)
  drone(s,play)
  const delta=(cold?1.32:.68)-(s.integrity>0?.45:0)
  s.heat=Math.max(0,s.heat-delta/60)
  if(s.heat<=0) s.outcome='loss'
  else if(s.tick===night) s.outcome='win'
  if(s.outcome!=='play') {
    if(s.reserved) refund(s)
    play(s.outcome)
  }
  else if(s.heat<20&&s.tick%300===0) play('warning')
  s.focus=Math.max(0,Math.min(45,s.focus+(s.emergency==='active'?1:-1)))
}
