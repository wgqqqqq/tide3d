import { Game, GamePanel } from '@tide3d/engine'
import { fronts, night, near, overhaulHeat, overhaulTicks, type State } from './station'

const ink=0x091c32, steel=0x233f58, white=0xf3fcff, pale=0xb5d4ea
const amber=0xffbb5b, teal=0x62f5db, alert=0xff796f

function frame(p:GamePanel,accent:number) {
  const w=p.width,h=p.height
  p.clear()
  for(let i=0;i<10;i++){
    p.rect(9-i,i,w-18+i*2,1,ink)
    p.rect(9-i,h-i-1,w-18+i*2,1,ink)
  }
  p.rect(0,10,w,h-20,ink)
  p.rect(18,0,36,3,accent)
  return p
}

function word(p:GamePanel,txt:string,x:number,y:number,size=17,color=white,align:'left'|'center'|'right'='left') {
  p.text(txt,x,y,{size,color,align})
}
function mono(p:GamePanel,txt:string,x:number,y:number,color=white,scale=2) {
  p.text(txt,x,y,{scale,color,gap:scale})
}
function time(seconds:number){
  return '0'+Math.floor(seconds/60)+':'+('0'+seconds%60).slice(-2)
}

export function instruments(game: Game<'ui'>) {
  function panel(x:number,y:number,w:number,h:number){
    const p=new GamePanel(w,h)
    game.ui.mount(p,{x:x/1280,y:y/800,width:w/1280,height:h/800})
    return p
  }
  const heat=panel(28,24,286,82),clock=panel(487,24,306,74)
  const storage=panel(966,24,286,82)
  const order=panel(966,113,286,83)
  const left=panel(28,690,286,82),right=panel(966,690,286,82)
  const tip=panel(383,690,514,82)
  const result=panel(381,255,518,272)
  const last=new Map<GamePanel,string>()
  const changed=(p:GamePanel,...keys:(number|string|boolean)[])=>{
    const key=keys.join('/')
    if(last.get(p)===key) return false
    last.set(p,key)
    return true
  }

  return function update(s:State) {
    const hp=Math.ceil(s.heat),alarm=hp<=25,color=alarm?alert:amber
    if(changed(heat,hp,s.integrity>0,s.storm)){
      frame(heat,color)
      heat.rect(21,19,6,20,color).rect(18,33,12,10,color)
      word(heat,'温室蓄热',42,18,19)
      const rate=((s.storm?1.32:.68)-(s.integrity>0?.45:0)).toFixed(2)
      mono(heat,'-'+rate+'/S',135,24,pale,1)
      mono(heat,('00'+hp).slice(-3),202,17,color,4)
      for(let i=0;i<25;i++) heat.rect(19+i*10,56,8,8,i*4<hp?color:steel)
    }

    const sec=Math.ceil((night-s.tick)/60), elapsed=180-sec
    if(changed(clock,sec,s.storm)){
      const accent=s.storm?alert:teal
      const next=fronts.flat().find(n=>n>elapsed)
      frame(clock,accent)
      word(clock,'距日出',19,19,16,pale)
      mono(clock,time(sec),80,17,white,3)
      word(clock,next? (s.storm?'寒潮 ':'寒潮前 ') + (next-elapsed)+'s':'风暴消散',286,18,17,accent,'right')
      clock.rect(19,53,268,4,steel)
      for(const [a,b] of fronts) clock.rect(19+Math.round(a*268/180),53,Math.round((b-a)*268/180),4,0xe07e71)
      clock.rect(18+Math.round(elapsed*268/180),49,3,12,white)
    }

    const jobs={
      dispatch:'携抢修包前往西侧',overhaul:'抢修焊接  '+Math.ceil(s.work/60)+'s',
      idle:s.heater&&!s.mine&&!s.cache?'等待信标补给':'待命',
      collect:'前往采矿机', deliver:'回仓  +'+s.cargo, rescue:'前往信标',
      repair:'送电池至蓄热器', weld:'焊接  '+Math.ceil(s.work/60)+'s',return:'返航'
    }
    const job=jobs[s.bot]
    if(changed(storage,job,s.stock)){
      frame(storage,teal)
      storage.rect(20,20,28,16,teal).rect(48,24,3,8,teal).rect(23,23,22,10,ink)
      for(let i=0;i<3;i++) storage.rect(25+i*7,25,5,6,teal)
      word(storage,'公用电池',61,15,19)
      mono(storage,('0'+s.stock).slice(-2),220,14,teal,4)
      mono(storage,'K-7',22,51,pale)
      word(storage,job,73,47,17,white)
    }

    const enabled=s.heater&&s.mine&&s.outcome==='play'
    const progress=s.bot==='overhaul'?Math.floor(32*(1-s.work/overhaulTicks)):0
    if(changed(order,enabled,s.emergency,s.stock>0,s.repairs,progress)){
      order.clear()
      if(enabled) {
        const waiting=s.emergency==='queued',booked=s.reserved===1
        const tint=booked?amber:s.stock>0?teal:pale
        frame(order,tint)
        order.rect(18,19,40,43,booked?amber:steel)
        mono(order,booked?'X':'Q',30,30,booked?ink:white,3)
        const status=waiting?'抢修排队中':booked?'正在抢修':'紧急抢修'
        word(order,status,73,13,18,tint)
        const price=booked?'锁定 1 节':s.stock>0?'用 1 节':'缺电池'
        word(order,price,269,14,16,white,'right')
        const hint=booked?'撤销并退还电池':'蓄热 +'+overhaulHeat+'   ·   修满耐久'
        word(order,hint,73,42,16,pale)
        if(booked) {
          order.rect(73,67,192,4,steel)
          if(progress>0) order.rect(73,67,6*progress,4,amber)
        }
      }
    }

    const device=near(s),durability=Math.ceil(s.integrity)
    const status=s.heater&&s.integrity<=0?'停机  /  等待维修':s.heater?'运行中  /  耐久 '+durability+'%':'3 节启动   ·   持续供暖'
    const drill=s.mine?'出井 '+Math.ceil(s.cycle/60)+'s   /   待运 '+s.bin:'3 节启动   ·   持续产电'
    function machine(p:GamePanel,key:string,title:string,detail:string,active:boolean,tint:number) {
      if(!changed(p,detail,active)) return
      frame(p,tint)
      p.rect(18,20,40,43,active?tint:steel)
      mono(p,active?'E':key,30,31,active?ink:white,3)
      word(p,title,75,12,20,tint)
      word(p,detail,75,44,17,white)
    }
    machine(left,'A','西侧  /  蓄热器',status,device===0,amber)
    machine(right,'D','东侧  /  采矿机',drill,device===1,teal)
    const act=[
      s.heater?'消耗 1 节应急供暖   +14':'消耗 3 节修复蓄热器',
      s.mine?'手动排冰   ·   出井提前 5 秒':'消耗 3 节启动采矿机',
      '消耗 2 节启动热泵   +28'
    ]
    const goal=s.heat<27&&s.stock>=2?'蓄热告急，靠近温室门口按 E 补充 28 点':!s.heater&&!s.mine?'让温室撑到日出   ·   靠近一侧设备投入电池':
      !s.heater?'攒够 3 节后去西侧修复蓄热器':
      !s.mine&&s.stock>=3?'去东侧启动采矿机，维持后续供电':
      !s.mine?'保留 3 节给东侧采矿机，等待信标补给':
      '蓄热不足时，去温室门口或蓄热器补热'
    const msg=s.tick<s.until?s.message:device<0?goal:'[ E ]   '+act[device]
    if(changed(tip,msg,alarm)){
      frame(tip,alarm?alert:white)
      word(tip,msg,257,12,19,alarm?alert:white,'center')
      word(tip,'WASD 移动    E 使用    Q 抢修    X 撤销    P 保存    R 重开',257,47,15,pale,'center')
    }
    if(changed(result,s.outcome)){
      if(s.outcome==='play') result.clear()
      else{
        const win=s.outcome==='win',accent=win?teal:alert
        frame(result,accent)
        mono(result,'POLAR  /  07',190,32,accent)
        word(result,win?'晨光抵达温室':'蓄热耗尽，温室冻毁',259,67,33,white,'center')
        let cause='按 Q 提前抢修，或在蓄热器旁按 E 应急供暖'
        if(!s.mine) cause='尝试先启动东侧采矿机，积攒后续补给'
        else if(!s.heater) cause='首批电池运回后，立即修复西侧蓄热器'
        word(result,win?'幼苗存活，研究站恢复了日间供电':cause,259,126,19,pale,'center')
        word(result,'坚守 '+elapsed+' 秒     /     主动供暖 '+s.boosts+' 次     /     抢修 '+s.repairs+' 次',259,161,16,pale,'center')
        result.rect(164,205,190,42,accent)
        word(result,'R    再次值班',259,214,18,ink,'center')
      }
    }
  }
}
