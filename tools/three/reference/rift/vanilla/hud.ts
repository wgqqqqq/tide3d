import * as T from 'three'
import {sheet,texture,random} from './sky'
import {type Run,next,zones,quota,duration,maximum,recharge,shieldLife} from './run'
const c=sheet(1280,800)
const ink='#141427',gold='#ffcc48',ice='#6fffea',paper='#fff9ea',pale='#d0d1e1',red='#ff555a',shadow='#100e21d1'
function box(x:number,y:number,w:number,h:number,col:string,slant=0){
  c.fillStyle=col;c.beginPath();c.moveTo(x+slant,y);c.lineTo(x+w+slant,y);c.lineTo(x+w,y+h);c.lineTo(x,y+h);c.fill()
}
function label(str:string,x:number,y:number,size:number,col=paper,weight=700,align:CanvasTextAlign='left',italic=0,spacing=0){
  c.save()
  c.translate(x,y);c.transform(1,0,-italic,1,0,0)
  c.fillStyle=col;c.textAlign=align;c.textBaseline='middle'
  c.font=weight+' '+size+'px "Arial","PingFang SC","Microsoft YaHei",sans-serif'
  c.letterSpacing=spacing+'px';c.fillText(str,0,0);c.restore()
}
function line(x:number,y:number,a:number,b:number,col:string,width=1){
  c.strokeStyle=col;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke()
}
function diamond(x:number,y:number,size:number,col:string){
  c.save();c.translate(x,y);c.rotate(Math.PI/4);box(-size/2,-size/2,size,size,col);c.restore()
}
function pad(n:number,k=2){return String(n).padStart(k,'0')}
function key(letter:string,x:number,y:number,s=26){
  box(x,y-s/2,s,s,paper,2);label(letter,x+s/2+1,y+1,s*.69,ink,900,'center',.1)
}
function controls(ready:boolean){
  const y=751
  const f=c.createLinearGradient(0,657,0,800);f.addColorStop(0,'#100e2300');f.addColorStop(1,'#100e23f7')
  c.fillStyle=f;c.fillRect(0,657,1280,143)
  line(61,706,1219,706,'#fff6df66')
  let x=63
  for(const [keys,desc] of [['AD','左右换道'],['E','护盾'],['P','保存'],['G',ready?'开始 / 暂停':'暂停 / 继续'],['R','重开']]){
    for(const k of keys){key(k,x,y,24);x+=31}
    label(desc,x+4,y+1,17,paper,600)
    x+=desc.length*16.4+48
  }
  label('K E Y B O A R D    /    01',1216,y,13,pale,700,'right',.14)
}
function intro(){
  const fade=c.createLinearGradient(0,200,797,348)
  fade.addColorStop(0,'#110f24f2');fade.addColorStop(.45,'#17152acb');fade.addColorStop(1,'#17122900')
  c.fillStyle=fade;c.fillRect(0,0,1280,800)
  for(let j=0;j<3;j++)box(67+j*14,57,10,20,j===2?gold:paper,9)
  label('R I F T    /    R U N N E R',130,68,14,paper,900,'left',.14)
  line(352,67,481,67,'#ffffff55')
  label('01  —  03',498,68,14,paper,900,'left',.09)
  label('SOLSTICE   //   60 SEC',1212,68,15,paper,700,'right',.12,1.8)
  label('裂隙飞驰',66,231,108,'#fc542d',1000,'left',.21,4)
  label('裂隙飞驰',60,224,108,paper,1000,'left',.21,4)
  box(68,314,183,42,gold,11)
  label('逐 日 航 线',164,336,25,ink,900,'center',.17)
  label('S O L S T I C E',277,336,24,paper,900,'left',.18)
  label('穿越三段裂谷，带着至少 6 枚能量核冲线。',69,422,20,paper,600)
  diamond(79,467,14,gold)
  label('能量核',97,468,16,paper,600)
  label('✹',190,468,23,red,900,'center')
  label('磁雷  −1',207,468,16,paper,600)
  box(300,461,20,4,red);box(300,470,20,4,red)
  label('光栅  −2',331,468,16,paper,600)
  label('开盾撞入带核光栅，免伤并夺取双倍基础分。',69,504,16,pale,500)
  box(65,565,296,68,'#fa5e2d',16)
  box(65,559,296,68,gold,16)
  box(94,575,37,36,ink,4)
  label('G',114,595,24,gold,900,'center',.12)
  label('启动引擎',152,594,24,ink,900,'left',.1,3)
  for(let i=0;i<3;i++)box(294+i*12,582,7,22,ink,9)
  controls(true)
}
function hud(r:Run){
  const fade=c.createLinearGradient(0,0,0,177);fade.addColorStop(0,'#0b0d24ca');fade.addColorStop(1,'#0b0d2400')
  c.fillStyle=fade;c.fillRect(0,0,1280,177)
  const sec=r.tick/60,ratio=r.tick/duration
  box(31,29,213,57,shadow,12)
  box(31,29,6,57,gold,12)
  label('0'+r.sector,62,60,34,gold,900,'left',.14)
  label(zones[r.sector-1],119,59,21,paper,800,'left',.1)
  label('SCORE',1070,38,13,gold,800,'left',.08,2)
  label(pad(r.score,6),1240,72,38,paper,900,'right',.12,1.5)
  const x=425,w=430
  label('进度',x,45,14,pale)
  label((ratio*100).toFixed(1)+'%',x+48,46,19,paper,800,'left',.12)
  label(pad(Math.floor(sec))+'.'+pad(Math.floor((r.tick%60)*100/60))+'  /  60 s',x+w,46,18,paper,800,'right',.1)
  for(let j=0;j<3;j++)box(x+j*w/3,70,w/3-5,6,'#ffffff4e',2)
  box(x,69,w*ratio,8,gold,2)
  diamond(x+w*ratio,73,11,paper)
  const event=next(r)
  if(event){
    const left=event[0]-r.tick
    box(534,99,212,60,shadow,0)
    for(let i=0;i<3;i++){
      const cell=event[1][i],a=548+i*40
      box(a,110,35,31,cell==='C'?'#ffe69032':'#ffffff16')
      if(cell==='m')label('✹',a+17,126,25,red,900,'center')
      if('XB'.includes(cell)){
        box(a+5,119,25,4,red);box(a+5,129,25,4,red)
      }
      if('CB'.includes(cell))diamond(a+17,126,cell==='B'?10:12,gold)
      if(i===r.lane+1)box(a,145,35,4,ice)
    }
    label((left/60).toFixed(1)+'s',732,131,21,left<=45?gold:paper,900,'right',.1)
    const threat=event[1][r.lane+1]
    const warning=left<=66&&'XmB'.includes(threat)
    const covered=r.shield>left
    box(534,157,212*Math.min(left/150,1),2,warning&&!covered?red:ice)
    if(warning){
      const alertColor=covered?ice:red
      const text=covered?'护盾覆盖':threat==='m'?'磁雷逼近':threat==='B'?'带核光栅':'光栅逼近'
      box(553,171,170,34,shadow,6)
      label(text,641,189,17,covered?ice:'#ff9396',800,'center',0,3)
      for(const d of [-1,1]){
        const x=638+d*(56+4*Math.sin(r.tick*.24))
        box(x,180,5,16,alertColor,4)
        box(x+d*9,180,4,16,alertColor,4)
      }
    }
  }else label('冲  线',640,129,27,gold,900,'center',.16)
  box(34,661,259,99,shadow,16)
  label('机体耐久',66,694,17,paper,800)
  label(String(r.hp)+' / '+maximum,272,694,21,paper,900,'right',.1)
  for(let i=0;i<maximum;i++)box(59+i*36,718,31,19,i<r.hp?r.hp<=2?red:ice:'#555366',5)
  box(1000,661,230,99,shadow,16)
  diamond(1044,710,24,gold);diamond(1044,710,11,ink)
  label('能量核',1079,689,15,paper,800)
  label(pad(r.cores),1076,726,40,gold,900,'left',.12)
  label('/  0'+quota,1139,730,23,pale,800,'left',.09)
  if(r.cores>=quota)label('✓',1200,725,22,ice)
  if(r.combo>=2)label('连收 × '+r.combo,1225,636,19,gold,900,'right',.1)
  box(517,713,246,49,shadow,10)
  key('E',542,737,24)
  const remaining=r.shield||r.cooldown
  label(r.shield?'护盾生效':r.cooldown?'冷却中':'护盾就绪',582,738,17,r.cooldown&&!r.shield?pale:ice,800)
  label(remaining?(remaining/60).toFixed(1)+'s':'1.75s',739,738,17,paper,800,'right',.1)
  box(517,759,246*(r.shield?r.shield/shieldLife:1-r.cooldown/recharge),3,ice)
  if(r.age<53){
    c.save();c.globalAlpha=Math.min(1,(53-r.age)/16)
    box(528,208-r.age*.5,224,44,shadow,7)
    label(r.notice,644,230-r.age*.5,21,r.effect==='hurt'?red:r.effect==='core'?gold:ice,900,'center',.12)
    c.restore()
  }
  if(r.tick%1200<101&&r.tick<duration){
    const age=r.tick%1200
    c.save()
    c.globalAlpha=Math.min(1,(101-age)/27)
    const msg=['看上方三格预判路况，金色为能量核','冰潮裂谷   /   路况间隔 2.5 秒','紫电风暴   /   路况间隔 2 秒'][r.sector-1]
    box(39,150,336,36,shadow,6)
    box(39,150,4,36,gold,6)
    label(msg,60,169,16,paper,700)
    c.restore()
  }
  if(r.saved) label(r.saveOk?'进度已保存':'无法写入存档',49,121,18,ice,800)
  if(r.phase==='play')label('G  暂停      P  保存      R  重开',1241,115,14,paper,600,'right')
}
function summary(r:Run){
  const paused=r.phase==='pause',win=r.phase==='win'
  box(0,0,1280,800,'#09091e99')
  box(335,191,589,392,'#111225f2',36)
  const accent=paused?ice:win?gold:red
  box(371,191,589,5,accent)
  label(paused?'S T A N D B Y':win?'F I N I S H':'S I G N A L   L O S T',642,249,15,accent,900,'center',.1)
  label(paused?'航程暂停':win?'逐日成功':'航程中断',640,318,58,paper,900,'center',.16)
  label(paused?'收集 6 枚能量核，保持耐久并冲线':win?'已穿越全部裂谷  ·  剩余耐久奖励 +'+r.hp*300:r.hp===0?'机体耐久耗尽':'能量核不足 6 枚',640,383,18,pale,600,'center')
  label('能量核  '+r.cores+'       格挡  '+r.blocks+'       受击  '+r.hits+'       得分  '+r.score,640,435,18,paper,800,'center')
  box(508,481,258,58,accent,11)
  label(paused?'G    继续飞驰':'R    返回待发',641,511,22,ink,900,'center',.09)
  controls(false)
}
const rand=random(945)
const streak=Array.from({length:93},()=>[rand()*Math.PI*2,rand(),rand()])
export function overlay(camera:T.PerspectiveCamera){
  const map=texture(c);map.generateMipmaps=false;map.minFilter=T.LinearFilter
  const plane=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({transparent:true,map,depthTest:false,depthWrite:false,fog:false}))
  plane.renderOrder=2000;camera.add(plane)
  return (r:Run)=>{
    const h=2*Math.tan(camera.fov*Math.PI/360)
    plane.scale.set(h*1.6,h,1);plane.position.z=-1
    c.clearRect(0,0,1280,800)
    const shade=c.createRadialGradient(640,382,212,640,380,772)
    shade.addColorStop(0,'#100a2600');shade.addColorStop(1,'#0e0a286e')
    c.fillStyle=shade;c.fillRect(0,0,1280,800)
    if(r.phase==='ready')intro()
    else{
      for(const [a,b,j] of streak){
        const m=(b+r.tick*(.009+j*.013))%1
        const x=Math.cos(a)*865,y=Math.sin(a)*520
        const l=.4+m*.7,k=l+j*.126
        c.globalAlpha=m*.45;line(640+x*l,279+y*l,640+x*k,279+y*k,paper,j*1.9)
      }
      c.globalAlpha=1
      if(r.age<18||r.shield){
        const color=r.age<18?r.effect==='hurt'?red:r.effect==='core'?gold:ice:ice
        const fx=c.createRadialGradient(640,400,250,640,400,745)
        fx.addColorStop(0,color+'00');fx.addColorStop(1,color)
        c.globalAlpha=r.age<18?.8-r.age*.04:.25;c.fillStyle=fx;c.fillRect(0,0,1280,800);c.globalAlpha=1
      }
      hud(r)
      if(r.phase!=='play')summary(r)
    }
    map.needsUpdate=true
  }
}
