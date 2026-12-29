import * as T from 'three'
import {stations,fronts,near,rate,repairSite,weldTicks,type State} from './model'

const css=`
*{box-sizing:border-box}
body{margin:0;background:#030c18;overflow:hidden}
#station{width:1280px;height:800px;position:absolute;top:50%;left:50%;transform-origin:center;font:500 15px "PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:#f4fbff;user-select:none;pointer-events:none}
#station canvas{position:absolute;inset:0;display:block;width:100%!important;height:100%!important}
#station .shade{position:absolute;inset:0;background:linear-gradient(180deg,#00112677,transparent 23%,transparent 69%,#0013268a),radial-gradient(ellipse at center,transparent 58%,#03132c66)}
#station .panel,#station .tag{position:absolute;border:1px solid #aedbff42;background:linear-gradient(100deg,#07182eef,#102842e3);box-shadow:0 5px 25px #06152e42;border-radius:15px}
.panel{padding:17px 22px}
#temp,#supply{width:285px;top:28px;height:114px}
#temp{left:32px}
#supply{right:32px}
#dispatch{right:32px;top:153px;width:285px;padding:13px 20px;line-height:1.5}
#dispatch.busy{border-color:#f7ac52;background:linear-gradient(100deg,#201e2efa,#453444ed)}
#dispatch .track{height:5px}
#dispatch .progress{height:100%;background:#ffc277}
#clock{left:50%;transform:translateX(-50%);text-align:center;position:absolute;top:30px;text-shadow:0 2px 9px #06162e}
#clock .time{font-size:39px;font-weight:650;letter-spacing:2px;line-height:1.25;font-variant-numeric:tabular-nums}
#clock .weather{padding:5px 15px;background:#091e38a3;border-radius:20px;font-size:14px;letter-spacing:1px}
.eyebrow{font-weight:650;letter-spacing:2px;font-size:14px;color:#bed8ef}
.val{display:flex;gap:12px;align-items:baseline;font-size:31px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.37}
.small{color:#bad1e0;font-size:14px;font-weight:500}
.warm{color:#ffc277}
.mint{color:#78f5d7}
.warn{color:#ff9879}
.track{height:8px;margin-top:7px;background:#30465e;border-radius:2px;overflow:hidden}
.bar{height:100%;background:repeating-linear-gradient(90deg,currentColor 0 10px,transparent 10px 12px)}
.battery{display:inline-block;border:2px solid currentColor;width:23px;height:13px;border-radius:3px;vertical-align:-1px;position:relative;margin-right:4px}
.battery:before{content:"";position:absolute;height:5px;width:3px;right:-5px;top:2px;background:currentColor}
.battery:after{content:"";position:absolute;inset:2px;background:currentColor}
#station .tag{padding:8px 14px;transform:translate(-50%,-100%);text-align:center;font-size:16px;font-weight:650;border-radius:10px;white-space:nowrap}
.tag:before{content:"";position:absolute;bottom:-11px;left:50%;height:11px;border-left:1px solid white}
.tag:after{content:"";position:absolute;bottom:-17px;left:calc(50% - 3px);width:6px;height:6px;transform:rotate(45deg);background:white}
.tag span{display:block;margin-top:2px;font-size:13px;font-weight:550}
#station .tag.focus{border-color:#7ff7e4;box-shadow:0 0 0 3px #7ff7e428}
#tip,#notice{left:50%;transform:translateX(-50%);white-space:nowrap;text-align:center}
#station #tip{bottom:65px;padding:13px 24px;border-radius:13px;letter-spacing:.5px;font-size:17px}
#station #notice{position:absolute;bottom:130px;color:#fff6d1;font-size:16px;background:#102336da;padding:8px 16px;border-radius:7px}
#keys{position:absolute;bottom:25px;width:100%;text-align:center;letter-spacing:.6px;color:#e0edff;text-shadow:0 1px 4px #092037;font-size:14px}
kbd{padding:2px 7px;margin:0 5px 0 20px;background:#cfeaff22;border:1px solid #cbe6ff66;border-radius:5px;font:700 14px system-ui}
#tip kbd{margin-left:0;color:#172e40;background:#80fae3}
#station #end{top:50%;left:50%;transform:translate(-50%,-50%);text-align:center;padding:38px 55px;line-height:1.85;font-size:17px;width:575px;background:#09192ff7;box-shadow:0 0 0 900px #010d1b83}
#end h1{margin:10px 0;font-size:35px}
#end kbd{margin-left:0}
`
export function setup(canvas:HTMLCanvasElement){
  const style=document.createElement('style')
  style.textContent=css
  document.head.append(style)
  const host=document.createElement('main')
  host.id='station'
  document.body.append(host)
  host.append(canvas)
  const make=(id:string,className='panel')=>{
    const d=document.createElement('div')
    d.id=id
    d.className=className
    host.append(d)
    return d
  }
  const resize=()=>host.style.transform='translate(-50%,-50%) scale('+Math.min(innerWidth/1280,innerHeight/800)+')'
  window.addEventListener('resize',resize)
  resize()
  make('shade','shade')
  const temp=make('temp'),supply=make('supply'),clock=make('clock','')
  const dispatch=make('dispatch')
  const tags=stations.map((_,i)=>make('tag'+i,'tag'))
  const tip=make('tip'),notice=make('notice',''),end=make('end')
  make('keys','').innerHTML='<kbd>W A S D</kbd> 移动 <kbd>E</kbd> 使用 <kbd>Q</kbd> 抢修 <kbd>X</kbd> 撤销 <kbd>P</kbd> 保存 <kbd>R</kbd> 重开'
  const set=(d:HTMLElement,html:string)=>{
    if(d.dataset.content!==html){d.innerHTML=html;d.dataset.content=html}
  }
  return (s:State,camera:T.Camera,msg:string)=>{
    const seconds=Math.ceil((10800-s.tick)/60)
    const front=fronts.find(f=>f[1]*60>s.tick)
    const weather=front?(front[0]===135?'极寒风暴':'寒潮')+(s.storm?'剩余 ':'将至 ')+Math.ceil(front[+s.storm]-s.tick/60)+' s':'风雪渐停'
    const pos=near(s)
    const flow=rate(s),col=s.heat<25?'warn':'warm'
    set(clock,'<div class="eyebrow">距 天 亮</div><div class="time">'+String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')+'</div><span class="weather '+(s.storm?'warn':'')+'">❄ &nbsp;'+weather+'</span>')
    set(temp,'<div class="eyebrow">极夜温室　/　储热</div><div class="val '+col+'">'+Math.ceil(s.heat)+'<span class="small">/ 100</span><span class="small '+(flow>0?'mint':'warm')+'" style="margin-left:auto">'+(flow>0?'+':'')+flow.toFixed(2)+' / 秒</span></div><div class="track"><div class="bar '+col+'" style="width:'+Math.ceil(s.heat)+'%"></div></div>')
    set(supply,'<div class="eyebrow"><i class="battery mint"></i> 公用电池</div><div class="val mint">'+String(s.stock).padStart(2,'0')+'<span class="small">枚可用</span></div><div class="small">搭档 07　<span class="mint">'+s.bot+(s.job?' · '+Math.ceil(s.job/60)+' s':'')+(s.cargo?' × '+s.cargo:'')+'</span></div>')
    dispatch.hidden=!(s.mine&&s.heater)
    dispatch.className=s.reserved?'panel busy':'panel'
    if(!dispatch.hidden){
      const count='<span class="small" style="float:right">完成 '+s.repairs+' 次</span>'
      const welding=s.bot==='焊接热芯'
      const distance=Math.hypot(s.bx-repairSite.x,s.bz-repairSite.z)
      const phase=s.emergency==='queued'?'等待搭档':welding?'焊接中':'距热芯 '+distance.toFixed(1)+' m'
      const bar=welding?'<div class="track"><div class="progress" style="width:'+100*(1-s.job/weldTicks)+'%"></div></div>':''
      set(dispatch,count+(s.reserved?
        '<b class="warm">抢修 · '+phase+'</b><div class="small">已预留 1 枚　 X 撤销并退回</div>'+bar:
        '<b class="mint">Q　紧急抢修</b><div class="small">消耗 1 枚 · 修复并补热 20</div>'))
    }
    const heat=s.wear>=100?'停机 · 需要维修':'耐久 '+Math.ceil(100-s.wear)+'%'
    const mine=(s.boost?'超频':'开采')+' · '+(s.ready===3?'已满':Math.floor(s.production/6.6)+'%')
    const states=[s.heater?heat:'供暖 +0.88 / 秒',s.mine?mine:'每 11 秒产 1 枚','应急供暖 +20']
    stations.forEach(({name,x,z},i)=>{
      const q=new T.Vector3(x,[4.04,4.04,5.45][i],z).project(camera)
      const tag=tags[i],left=640+q.x*640,top=400-q.y*400
      const active=i===0?s.heater:i===1?s.mine:true
      tag.hidden=left<73||left>1207||top<180||top>638||(!dispatch.hidden&&left>890&&top<310)||q.z>1||(i===2&&s.z<-7.5)
      tag.className='tag'+(pos===i?' focus':'')
      tag.style.left=left+'px';tag.style.top=top+'px'
      set(tag,name+(active?'':' · 2 枚')+'<span class="'+(active&&i!==2?'mint':'warm')+'">'+states[i]+'</span>')
    })
    let hint=''
    if(!s.heater&&!s.mine)hint='<b class="warm">← 先供暖</b>　仅够启动一台设备　<b class="mint">先开采 →</b>'
    else if(!s.heater)hint=s.stock>=2?'向左走到蓄热器旁，恢复供暖':'等待机器人带回 2 枚电池，再启动左侧蓄热器'
    else if(!s.mine){
      if(s.stock>=2)hint='向右走到采矿机旁，恢复补给'
      else if(s.cache||s.bot==='运送入库')hint='等待储备电池送达，再启动右侧采矿机'
      else hint='储备耗尽 · 按 R 再试，下次先留 2 枚启动矿机'
    }
    else hint=s.heat<30?'储热不足 · 到温室消耗 1 枚电池补充 20 点':'守到天亮 · 机器人会消耗电池自动维护'
    if(s.heater&&s.mine&&s.tick>=105*60&&s.tick<174*60){
      const danger=s.heat<Math.min(60,1.22*(174-s.tick/60)+8)
      if(danger)hint='极寒预警 · 到温室门口按 E 应急供暖'
    }
    if(s.heater&&!s.mine&&s.stock>=2){
      hint='尽快启动右侧矿机 · '+Math.max(1,Math.ceil((68-s.wear)/2.1))+' 秒后维修将消耗 1 枚'
    }
    if(s.reserved)hint=s.emergency==='queued'?'抢修已排队 · 先完成当前工作':'机器人正在抢修 · 按 X 可撤销'
    const action=[s.heater?'更换热芯 · 1 枚':'修复蓄热器 · 2 枚',s.mine?s.boost?'恢复供暖优先':'超频采矿 · 额外耗热 0.24 / 秒':'启动采矿机 · 2 枚','应急供暖 +20 · 1 枚'][pos]
    const prompt=pos>=0&&(pos!==2||s.heater||s.mine)?'<kbd>E</kbd> '+action:''
    set(tip,prompt+(prompt&&hint?'　<span class="small">':'')+hint+(prompt?'</span>':''))
    notice.hidden=!msg
    notice.textContent=msg
    end.hidden=s.outcome==='play'
    if(!end.hidden){
      const win=s.outcome==='win'
      set(end,'<div class="eyebrow">极 夜 温 室　 /　 '+(win?'06:00':'值守 '+Math.floor(s.tick/60)+' 秒')+'</div><h1 class="'+(win?'mint':'warm')+'">'+(win?'天亮了，幼苗存活':'储热耗尽，温室冻毁')+'</h1>'+(win?'剩余储热 '+Math.ceil(s.heat)+' 点，库存 '+s.stock+' 枚电池。':!s.heater?'缺少持续供暖。尽早修复左侧蓄热器。':!s.mine?'电池用尽，蓄热器失修。储备送达后尽快开启采矿机。':s.boost?'超频占用供暖功率。在矿机旁按 E 恢复常规供电。':'寒潮时热量流失过快。到温室门口按 E 补充储热。')+'<br><br><kbd>R</kbd> 重新值守')
    }
  }
}
