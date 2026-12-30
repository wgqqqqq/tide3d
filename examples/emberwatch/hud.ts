import { GamePanel, type Level } from '@tide3d/engine'
import type { Building, Placement } from '@tide3d/engine/kits'

type Point={x:number,z:number}
type Display={
  phase:string,objective:string,seconds:number,hp:number,hearthHp:number,wood:number,amber:number,
  selection:string|null,preview:Placement|null,buildings:readonly Building[],enemies:(Point&{boss:boolean})[],
  wave:number,kills:number,upgrade:boolean,pos:Point,yaw:number,nodes:(Point&{kind:string})[],
  hurt:boolean,toast:string,near:string,
}
const ink=0x142637, slate=0x253e50, cool=0x3c5e67, milk=0xfff1d3
const ice=0x72e6db, gold=0xffbe50, red=0xff6e72, muted=0xacbdc1
function line(p:GamePanel,text:string,x:number,y:number,scale=2,color=milk,center=false) {
  p.text(text,x,y,{scale,color,align:center?'center':'left'})
}
function diamond(p:GamePanel,x:number,y:number,r:number,color:number) {
  for(let i=1-r;i<r;i++) {
    const k=r-1-Math.abs(i)
    p.rect(x-k,y+i,2*k+1,1,color)
  }
}
function plate(p:GamePanel,x:number,y:number,w:number,h:number,color=ink) {
  p.rect(x+5,y,w-10,h,color).rect(x,y+5,w,h-10,color)
}
function meter(p:GamePanel,y:number,value:number,color:number,label:string) {
  line(p,label,19,y,2,color)
  p.rect(108,y,160,14,slate)
  if(value>0) p.rect(108,y,Math.round(value*1.6),14,color)
  for(let i=1;i<5;i++) p.rect(108+32*i,y,2,14,ink)
  line(p,String(value),282,y)
}

export function makeHud(level:Level<'ui'>) {
  const panel=(w:number,h:number,anchor:'top-left'|'top'|'top-right'|'bottom-left'|'bottom'|'bottom-right'|'center')=>{
    const p=new GamePanel(w,h)
    level.mount(p,{anchor,width:w/1480,margin:.023})
    return p
  }
  const status=panel(340,108,'top-left')
  const task=panel(496,84,'top')
  const radar=panel(191,191,'top-right')
  const build=panel(428,98,'bottom-left')
  const help=panel(390,126,'bottom-right')
  const action=panel(518,95,'bottom')
  const modal=panel(702,238,'center')
  const cache=new Map<GamePanel,string>()
  function redraw(p:GamePanel,key:string) {
    if(cache.get(p)===key) return false
    cache.set(p,key)
    p.clear()
    return true
  }
  return function paint(d:Display) {
    const ready=d.phase==='ready', night=d.phase==='night'||d.wave>0
    const color=night?ice:gold
    if(redraw(status,[d.hp,d.hearthHp,d.wood,d.amber,d.upgrade,d.hurt].join('/'))) {
      plate(status,0,0,340,108,d.hurt?0x632f46:ink)
      meter(status,16,d.hp,red,'KEEPER')
      meter(status,42,d.hearthHp,gold,d.upgrade?'CROWN':'FIRE')
      status.rect(16,68,308,2,slate)
      diamond(status,26,87,9,ice)
      line(status,'WOOD '+d.wood,44,80,2,ice)
      diamond(status,179,87,9,gold)
      line(status,'AMBER '+d.amber,195,80,2,gold)
    }
    if(redraw(task,[d.phase,d.objective,d.seconds,d.wave].join('/'))) {
      plate(task,0,0,496,84)
      task.rect(39,0,418,4,color)
      const title=ready?'EMBERWATCH':(night?'DAWN':'NIGHT')+' IN '+d.seconds+'S'
      diamond(task,59,25,8,color)
      diamond(task,437,25,8,color)
      line(task,title,248,15,3,color,true)
      line(task,d.objective,248,54,2,milk,true)
    }
    const dx=(x:number)=>Math.round(Math.max(9,Math.min(181,95+x*5.62)))
    const mapKey=[dx(d.pos.x),dx(d.pos.z),Math.round(d.yaw*15),d.nodes.length,d.buildings.length,d.wave,
      ...d.enemies.map(e=>dx(e.x)*200+dx(e.z))].join('/')
    if(redraw(radar,mapKey)) {
      plate(radar,0,0,191,191)
      radar.rect(12,12,167,167,0x274b50).rect(94,12,2,167,cool).rect(12,94,167,2,cool)
      for(const n of d.nodes) diamond(radar,dx(n.x),dx(n.z),4,n.kind==='wood'?ice:gold)
      for(const b of d.buildings) {
        const x=dx(b.x),z=dx(b.z)
        if(b.key==='hearth') {diamond(radar,x,z,10,gold);diamond(radar,x,z,5,ink)}
        else radar.rect(x-4,z-4,8,8,b.key==='lantern'?milk:muted)
      }
      for(const e of d.enemies) diamond(radar,dx(e.x),dx(e.z),e.boss?8:6,red)
      const x=dx(d.pos.x),z=dx(d.pos.z)
      for(let i=0;i<=12;i++) radar.rect(Math.round(x-i*Math.sin(d.yaw))-1,Math.round(z-i*Math.cos(d.yaw))-1,3,3,milk)
      diamond(radar,x,z,8,ink)
      diamond(radar,x,z,6,milk)
      line(radar,'N',18,19,2)
      radar.button('center',0,0,191,191)
    }
    if(redraw(build,[d.selection,d.wood,d.amber,d.hearthHp>0].join('/'))) {
      plate(build,0,0,428,98)
      const cards:[string,number,number][]=[['hearth',4,2],['lantern',3,2],['fence',2,0]]
      cards.forEach(([key,w,a],i)=>{
        const x=8+i*139
        const active=key===d.selection
        const built=key==='hearth'&&d.hearthHp>0
        const can=d.wood>=w && d.amber>=a
        plate(build,x,8,133,82,active?cool:slate)
        if(active) build.rect(x+4,8,125,4,gold)
        line(build,(i+1)+' '+key.toUpperCase(),x+66,25,2,active?gold:milk,true)
        if(built) line(build,'LIT',x+66,55,2,gold,true)
        else {
          diamond(build,x+27,62,8,d.wood<w?red:ice)
          line(build,String(w),x+44,55,2,can?milk:muted)
          diamond(build,x+81,62,8,d.amber<a?red:gold)
          line(build,String(a),x+98,55,2,can?milk:muted)
        }
        build.button(key,x,8,133,82)
      })
    }
    if(redraw(help,d.selection??'normal')) {
      plate(help,0,0,390,126)
      const buttons=d.selection?
        [['place','F PLACE'],['rotate','Q TURN'],['cancel','B BACK']]:
        [['interact','E GATHER'],['attack','SPACE SWING'],['pause','P II']]
      const widths=d.selection?[126,115,113]:[122,157,75]
      let x=9
      buttons.forEach(([key,name],i)=>{
        const w=widths[i]
        plate(help,x,10,w,47,i===0?cool:slate)
        line(help,name,x+Math.floor(w/2),26,2,i===0?ice:milk,true)
        help.button(key,x,10,w,47,{hold:key==='attack'||key==='interact'})
        x+=w+9
      })
      line(help,'K SAVE   L LOAD   R RESTART',195,70,2,muted,true)
      ;['save','load','restart'].forEach((k,i)=>help.button(k,i*130,60,130,36))
      line(help,'J STRIKE   H REPAIR   U CAMP',195,99,2,ice,true)
      ;['strike','repair','stream'].forEach((k,i)=>help.button(k,i*130,96,130,30))
    }
    const reason=d.preview?.reason
    let header=d.toast || (d.near?'HOLD E  /  '+d.near.toUpperCase():night?'HOLD SPACE NEAR THE FIRE':'WASD MOVE   SHIFT RUN')
    let footer=night?'WAVE '+d.wave+'/6    SLAIN '+d.kills:'DRAG LOOK   C CENTER   X DISMANTLE'
    let tint=gold
    if(ready) {header='WASD TO BEGIN';footer='DRAG TO LOOK    SHIFT TO RUN'}
    else if(d.selection) {
      header=d.preview?.ok?'F PLACE '+d.selection.toUpperCase():reason==='resources'?'GATHER MORE MATERIALS':
        reason==='occupied'?'ALREADY OCCUPIED':'BLOCKED  /  MOVE TO OPEN GROUND'
      footer=d.toast||'AIM WITH CAMERA   Q TURN   B BACK'
      tint=d.preview?.ok?ice:red
    }
    if(redraw(action,[header,footer,tint].join('/'))) {
      plate(action,0,0,518,95)
      line(action,header,259,19,header.length<=26?3:2,tint,true)
      line(action,footer,259,61,2,muted,true)
      action.button('interact',0,0,518,95,{hold:true})
    }
    if(redraw(modal,[d.phase,d.toast,d.kills].join('/')) && ['won','lost','paused'].includes(d.phase)) {
      const pause=d.phase==='paused', won=d.phase==='won'
      const tint=pause?ice:won?gold:red
      plate(modal,0,0,702,238)
      modal.rect(52,0,598,6,tint)
      line(modal,pause?'WATCH PAUSED':won?'SUNRISE':'NIGHTFALL',351,33,5,tint,true)
      line(modal,pause?'P RESUME  /  K SAVE  /  L LOAD':d.objective,351,95,3,milk,true)
      line(modal,pause?'GATHER WOOD AND AMBER THEN BUILD A HEARTH':
        'WAVES '+d.wave+'/6    WRAITHS SLAIN '+d.kills,351,144,2,muted,true)
      line(modal,pause?'TWO LANTERNS + THREE KILLS LIGHT THE CROWN':'R RESTART     L RESTORE',351,190,2,tint,true)
      modal.button(pause?'pause':'restart',0,0,702,238)
    }
  }
}
