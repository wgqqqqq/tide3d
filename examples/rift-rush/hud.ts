import {GamePanel, type Game} from '@tide3d/engine'
import {chart, period, type Run} from './race'
import {mint,gold,cream,red} from './ink'

const navy=0x111933, slate=0x283554, steel=0x526388, silver=0xa6c1d8, white=0xffffff
function text(panel:GamePanel,value:string,x:number,y:number,size:number,color=white,
              align:'left'|'right'|'center'='left',italic=false) {
  panel.text(value,x,y,{size,color,align,italic})
}
function bar(p:GamePanel,x:number,y:number,w:number,h:number,c:number,slant=.24){
  for(let j=0;j<h;j++)p.rect(x+Math.round((h-j-1)*slant),y+j,w,1,c)
}
function key(p:GamePanel,name:string,caption:string,x:number,y:number){
  bar(p,x,y,31,30,slate)
  text(p,name,x+19,y+3,21,mint,'center',true)
  text(p,caption,x+49,y+3,19,cream)
}
function brand(p:GamePanel,x:number,y:number){
  for(let i=0;i<3;i++)bar(p,x+i*15,y,10,23,i===2?gold:red,.5)
  text(p,'AERO   /   07',x+65,y,21,cream,'left',true)
}
function opening(p:GamePanel){
  bar(p,46,46,245,45,navy)
  brand(p,68,57)
  const x=54,y=111
  for(const [dx,dy,c] of [[-8,11,red],[-3,6,navy],[0,1,navy],[0,0,cream],[2,0,cream],[4,0,cream],[2,2,cream]]){
    text(p,'裂隙飞驰',x+dx,y+dy,106,c,'left',true)
  }
  bar(p,48,244,210,54,gold);bar(p,268,244,245,54,navy)
  text(p,'鸣砂航线',72,250,34,navy,'left',true)
  text(p,'D U N E   /   R U N',292,260,20,white,'left',true)
  bar(p,46,537,420,44,navy)
  text(p,'60 秒穿越三峡  /  集齐 6 枚能量核冲线',68,546,20,cream)
  bar(p,44,595,260,76,gold)
  bar(p,59,607,52,51,navy)
  text(p,'G',90,611,37,gold,'center',true)
  text(p,'出 发',153,607,39,navy,'left',true)
  for(let i=0;i<3;i++)bar(p,314+i*18,595,11,76,i===2?cream:gold)
  p.rect(0,715,1280,85,navy)
  key(p,'A','左移',54,742);key(p,'D','右移',183,742);key(p,'E','护盾',320,742)
  key(p,'G','暂停 / 继续',460,742);key(p,'P','保存',650,742);key(p,'R','重开',790,742)
  p.rect(957,742,2,30,steel)
  text(p,'避开路障与电网',990,742,21,cream)
}
const regions=['赤砂风谷','冰裂海岸','绯夜断层']
const format=(n:number,digits=2)=>String(n).padStart(digits,'0')
const sec=(ticks:number)=>(ticks/60).toFixed(1)
function placard(p:GamePanel,s:Run){
  p.clear()
  bar(p,-30,0,326,82,navy)
  bar(p,15,17,57,49,gold)
  text(p,'0'+s.sector,49,24,30,navy,'center',true)
  text(p,regions[s.sector-1],96,15,25,cream)
  text(p,'S E C T O R   /   0 3',97,49,13,silver)
}
function odometer(p:GamePanel,s:Run){
  p.clear()
  bar(p,2,0,355,82,navy)
  text(p,'得分',51,26,19,silver)
  text(p,format(s.score,6),272,15,39,white,'right',true)
}
function route(p:GamePanel,s:Run){
  p.clear()
  bar(p,1,-1,545,62,navy)
  text(p,'距终点',43,18,18,silver)
  text(p,sec(3600-s.tick)+' s',196,12,27,cream,'right',true)
  for(let i=0;i<3;i++){
    const x=221+i*97
    bar(p,x,27,91,10,steel)
    bar(p,x,27,Math.min(91,Math.max(0,Math.floor((s.tick-i*1200)*91/1200))),10,mint)
  }
}
function status(p:GamePanel,s:Run){
  p.clear()
  bar(p,-36,11,301,88,navy)
  text(p,'耐久',28,25,18,silver)
  for(let i=0;i<4;i++)bar(p,91+i*36,26,30,16,s.hp>i?s.hp===1?red:cream:slate)
  text(p,'能量核',27,57,19,gold)
  text(p,format(s.cores)+'  /  06',224,50,29,s.cores>=6?mint:gold,'right',true)
  bar(p,993,11,322,88,navy)
  bar(p,1033,31,46,45,s.shield?mint:slate)
  text(p,'E',1060,37,26,s.shield?navy:mint,'center',true)
  const shield=s.shield?'护盾 '+sec(s.shield)+' s':s.cooldown?'冷却 '+sec(s.cooldown)+' s':'护盾就绪'
  text(p,shield,1105,28,22,s.cooldown&&!s.shield?silver:mint)
  bar(p,1102,63,137,7,steel)
  bar(p,1102,63,Math.floor((period-s.cooldown)*137/period),7,mint)
  const next=chart.find(([t])=>t>s.tick)
  bar(p,484,27,299,54,navy)
  text(p,next?sec(next[0]-s.tick)+' s':'冲线',515,40,22,cream)
  for(let i=0;i<3;i++){
    const k=next?next[1][i]:'.', x=602+53*i
    const c=k==='X'?0xff4427:k==='o'?gold:k==='!'||k==='*'?0xf13990:slate
    bar(p,x,36,44,31,c)
    text(p,k==='.'?'':k==='X'?'×':k==='!'?'!':'◆',x+26,37,23,k==='o'?navy:k==='*'?gold:white,'center')
    if(i===s.lane+1) bar(p,x-3,71,43,5,mint)
  }
}
function message(s:Run){
  const duration=s.tick-s.effectAt
  if(duration<43){
    switch(s.effect){
      case 'sun':return ['能量核  + 500',gold] as const
      case 'steal':return ['破网夺核  + 1000',gold] as const
      case 'guard':return ['护盾格挡  + 200',mint] as const
      case 'crash':return ['路障撞击   − 1',0xff674e] as const
      case 'burn':return ['电网灼烧   − 2',0xff67ac] as const
    }
  }
  if(s.tick<108)return ['收集金色能量核',gold] as const
  if(s.tick%1200<67)return [regions[s.sector-1],cream] as const
  const next=chart.find(([t])=>t>s.tick)
  if(next && next[1].includes('*'))return ['带电能量核  /  E 开盾夺取',gold] as const
  return ['',white] as const
}
function intermission(p:GamePanel,s:Run,restored:boolean){
  const paused=s.phase==='pause',win=s.phase==='win'
  const tag=paused?(restored?'存档已载入':'比赛暂停'):win?'冲线成功':s.hp?'能量不足':'机体损毁'
  const c=paused?mint:win?gold:0xff6244
  bar(p,320,166,560,403,navy)
  bar(p,416,166,562,9,c)
  text(p,paused?'P A U S E':win?'F I N I S H':'R U N   /   F A I L E D',660,209,20,c,'center',true)
  text(p,tag,655,243,53,white,'center',true)
  text(p,'得分    '+format(s.score,6),650,323,34,gold,'center')
  text(p,'能量核   '+s.cores+' / 6      耐久   '+s.hp+' / 4      格挡   '+s.blocks,638,390,21,cream,'center')
  text(p,paused?'A / D  换道      E  护盾      P  保存      R  重开':win?'已穿越全部三段航线':'保留耐久并集齐 6 枚能量核',629,435,20,silver,'center')
  bar(p,476,484,259,51,c)
  text(p,paused?'G    继续飞驰':'R    返回起点',608,493,27,navy,'center',true)
}
export function display(game: Game<'ui'>){
  function panel(w:number,h:number,x:number,y:number){
    const p=new GamePanel(w,h)
    game.ui.mount(p,{x:x/1280,y:y/800,width:w/1280,height:h/800})
    return p
  }
  const info=panel(320,84,0,0),time=panel(568,64,356,0),points=panel(308,84,972,0)
  const bottom=panel(1280,96,0,704)
  const flash=panel(360,52,460,103),modal=panel(1280,800,0,0)
  const save=panel(230,44,1035,112)
  let prev='',notice='',saving=false,sector=0,meters='',clock=''
  return (s:Run,restored:boolean,saved:boolean)=>{
    if(s.phase!==prev){
      prev=s.phase;modal.clear()
      if(s.phase==='ready'){
        opening(modal);info.clear();time.clear();points.clear();bottom.clear()
        sector=0;meters='';clock=''
      }
      else if(s.phase!=='play') intermission(modal,s,restored)
    }
    if(s.phase==='play'||s.phase==='pause'){
      if(s.sector!==sector){sector=s.sector;placard(info,s)}
      odometer(points,s)
      const elapsed=sec(3600-s.tick)
      if(elapsed!==clock){ clock=elapsed;route(time,s) }
      const gate=chart.find(([t])=>t>s.tick)
      const change=[s.lane,s.hp,s.cores,sec(s.cooldown),sec(s.shield),
        Boolean(s.shield),Boolean(s.cooldown),gate?.[0],sec((gate?.[0]??3600)-s.tick)].join('/')
      if(change!==meters){meters=change;status(bottom,s)}
    }else if(s.phase!=='ready'){
      route(time,s);odometer(points,s);status(bottom,s)
    }
    const [str,col]=message(s)
    const msg=s.phase==='play'?str:''
    if(notice!==msg){
      notice=msg;flash.clear()
      if(msg){
        const w=60+msg.length*21
        bar(flash,175-w/2,1,w,46,navy)
        text(flash,msg,180,10,22,col,'center')
      }
    }
    saved=saved && s.phase==='play'
    if(saved!==saving){
      saving=saved;save.clear()
      if(saved){bar(save,0,0,201,42,mint);text(save,'进度已保存',106,8,21,navy,'center')}
    }
  }
}
