import * as T from 'three'
import {random,sheet,texture,haze,backdrop} from './sky'
import {duration} from './run'

const {sin,cos,PI}=Math, tau=PI*2
export const speed=.61
const end=duration*speed
export function axis(s:number){
  return 22*sin(s*.016-.5)+9*sin(s*.026+1.1)
}
export function level(s:number){
  return 5*sin(s*.021-.15)+8*sin(s*.008)
}
export function yaw(s:number){
  return -Math.atan((axis(s+1)-axis(s-1))/2)
}
export function pitch(s:number){
  return Math.atan((level(s+1)-level(s-1))/2*cos(yaw(s)))
}
export function point(s:number,x=0,y=0){
  const a=yaw(s)
  return new T.Vector3(axis(s)+x*cos(a),level(s)+y,-s-x*sin(a))
}
export function align(obj:T.Object3D,s:number,x:number,y:number){
  obj.position.copy(point(s,x,y))
  obj.rotation.set(pitch(s),yaw(s),0,'YXZ')
}
class Batch {
  xyz:number[]=[]
  rgb:number[]=[]
  tri(a:T.Vector3,b:T.Vector3,c:T.Vector3,col:string|T.Color){
    this.xyz.push(...a.toArray(),...b.toArray(),...c.toArray())
    const color=new T.Color(col)
    for(let i=0;i<3;i++)this.rgb.push(color.r,color.g,color.b)
  }
  quad(a:T.Vector3,b:T.Vector3,c:T.Vector3,d:T.Vector3,col:string|T.Color){
    this.tri(a,b,c,col);this.tri(a,c,d,col)
  }
  prism(s:number,x:number,y:number,width:number,height:number,depth:number,col:string,tilt=0){
    const v=(i:number,j:number,k:number)=>point(s+k*depth*.5,x+width*i*.5+j*tilt,y+j*height)
    for(const side of [-1,1]){
      this.quad(v(-1,0,side),v(1,0,side),v(1,1,side),v(-1,1,side),col)
      this.quad(v(side,0,1),v(side,1,1),v(side,1,-1),v(side,0,-1),new T.Color(col).multiplyScalar(.44))
    }
    this.quad(v(1,1,1),v(-1,1,1),v(-1,1,-1),v(1,1,-1),new T.Color(col).multiplyScalar(1.45))
    this.quad(v(1,0,1),v(-1,0,1),v(-1,0,-1),v(1,0,-1),new T.Color(col).multiplyScalar(.34))
  }
  build(){
    const geo=new T.BufferGeometry()
    geo.setAttribute('position',new T.Float32BufferAttribute(this.xyz,3))
    geo.setAttribute('color',new T.Float32BufferAttribute(this.rgb,3))
    return new T.Mesh(geo,new T.MeshBasicMaterial({side:T.DoubleSide,vertexColors:true}))
  }
}
function asphalt(){
  const w=1024,h=1536,c=sheet(w,h),rand=random(913)
  const metal=c.createLinearGradient(0,0,w,0)
  for(const [n,a] of ['#142039','#353c56','#262b46','#47455c','#292d45','#373d54','#192139'].entries())metal.addColorStop(n/6,a)
  c.fillStyle=metal;c.fillRect(0,0,w,h)
  for(let i=0;i<2300;i++){
    c.globalAlpha=rand()*.066;c.fillStyle=rand()<.45?'#00000c':'#f4defe'
    c.fillRect(rand()*w,rand()*h,1+rand()*3,24+rand()*380)
  }
  c.globalAlpha=1
  const line=(x:number,y:number,r:number,b:number,color:string)=>{c.fillStyle=color;c.fillRect(x,y,r,b)}
  for(let i=0;i<3;i++){
    const x=80+i*288
    for(let y=0;y<h;y+=512){
      line(x,y,288,4,'#16182b');line(x,y+4,288,2,'#72708a')
      for(const d of [x+21,x+265]){
        line(d,y,2,512,'#212137')
        line(d+2,y,1,512,'#626178')
        for(let j=0;j<3;j++)line(d-5,y+j*14+21,12,5,'#17182a')
      }
      for(const d of [x+57,x+229])line(d,y,4,512,'#272a404f')
    }
    for(const j of [0,1]){
      c.strokeStyle='#9498ab66';c.lineWidth=8
      c.beginPath();c.moveTo(x+103,263+j*32);c.lineTo(x+144,231+j*32);c.lineTo(x+185,263+j*32);c.stroke()
    }
    if(i){
      line(x-6,0,12,h,'#111b32')
      line(x-2,0,4,h,'#8790a2')
      for(let y=0;y<h;y+=256){line(x-4,y,8,119,'#ededdb');line(x-4,y+137,8,21,'#adb4cb')}
    }
  }
  for(let k=0;k<2;k++){
    c.save()
    if(k){c.translate(w,0);c.scale(-1,1)}
    line(0,0,80,h,'#151c30');line(0,0,12,h,'#dce3de');line(68,0,7,h,'#ffac48')
    for(let y=0;y<h;y+=96){
      line(25,y,21,81,'#6c748d')
      line(27,y+3,17,78,'#39425d')
      line(53,y,4,21,'#daeafb')
    }
    c.shadowBlur=20;c.shadowColor='#1bfff1'
    line(11,0,6,h,'#89fff9')
    c.restore()
  }
  const t=texture(c);t.wrapT=T.RepeatWrapping;t.anisotropy=8
  return t
}
const rock=[
  ['#552f56','#8f455b','#b95353','#f67a54','#ffbc74','#362749'],
  ['#232454','#2a5694','#328ab9','#74cde3','#d2faff','#19294c'],
  ['#361947','#6d2661','#ae366e','#ff5881','#ffac80','#201635']
]
function island(batch:Batch,rand:()=>number,sector:number,x:number,y:number,s:number,r:number,height:number,float:boolean){
  const colors=rock[sector],n=sector===1?6:8
  const rings:T.Vector3[][]=[]
  const angle=rand(),skew=rand()-.5
  const layout=float?[[0,-1],[.79,-.44],[1,-.16],[.98,-.09],[.84,0]]:
    sector===1?[[1.56,-1],[1,-.63],[.85,-.3],[.5,-.15],[.05,0]]:
    [[1.59,-1],[1.17,-.55],[.86,-.23],[.92,-.165],[.8,-.053],[.69,0]]
  const facings=Array.from({length:n},()=>.76+rand()*.36)
  for(const [scale,z] of layout){
    const ring=[]
    for(let j=0;j<n;j++){
      const a=angle+j*tau/n,rr=facings[j]*r*scale
      ring.push(new T.Vector3(x+rr*cos(a)+skew*z*r,y+height*(z+(z===0?0:.037*(rand()-.5))),-s+rr*sin(a)))
    }
    rings.push(ring)
  }
  for(let i=1;i<rings.length;i++)for(let j=0;j<n;j++){
    const k=(j+1)%n,a=rings[i-1],b=rings[i]
    const lit=Math.round(1.15+1.2*cos(angle+(j+.6)*tau/n+2.63))
    const idx=Math.min(4,lit+(i===rings.length-1?2:i===3?-1:i===1?-1:0))
    const color=new T.Color(colors[idx<0?5:idx]).multiplyScalar(.68+.49*rand())
    batch.tri(a[j],a[k],b[j],color)
    batch.tri(b[j],a[k],b[k],color.multiplyScalar(.76+.5*rand()))
    if(i===rings.length-1) batch.tri(b[0],b[j],b[k],colors[4])
  }
}
function glacier(batch:Batch,s:number,d:number){
  // Glacial sails refract the light into a pale core and two dark, jagged edges.
  for(let k=0;k<3;k++){
    const x=d*(12.1+k*3.8), z=s+3*k
    const tip=point(z-2,x-d*(1.2+k*1.3),9+Math.sin(z)*4+k*4)
    const foot=point(z,x,-5)
    const crest=point(z-1,x,5+k)
    const side=point(z,x+2.65*d,-2)
    batch.tri(foot,crest,tip,'#77dcea')
    batch.tri(crest,side,tip,'#b4fafd')
    batch.tri(foot,crest,side,'#1a71a8')
    batch.tri(foot,point(z-4,x-1.9*d,0),tip,'#4398cd')
    batch.tri(foot,point(z,x+.21*d,-5),tip,'#efffff')
  }
}
function deflector(batch:Batch,s:number,d:number){
  // Cantilevered sections of a fractured induction tunnel.
  for(let i=0;i<3;i++){
    const at=s+i*3.5
    batch.prism(at,10.2*d,-2,1.27,7,1.2,'#251830',-.9*d)
    batch.prism(at,9.3*d,5,1.27,7,1.2,'#49264e',-8.1*d)
    batch.prism(at-.06,9.3*d,5,.23,7,1.31,'#ff68dc',-8.1*d)
    batch.prism(at-.06,10.2*d,0,.26,5,1.31,'#ff7780',-.9*d)
    batch.prism(at,1.22*d,11.9,1.26,.63,1.23,'#fe9ed1')
  }
}
function scenery(scene:T.Scene){
  const rand=random(1238)
  for(let start=-100;start<end+220;start+=100){
    const batch=new Batch()
    for(let s=start;s<start+100;s+=10){
      const sector=Math.max(0,Math.min(2,Math.floor((s+42)/(1200*speed))))
      const glow=['#ffb659','#4cfbff','#ff7bdb'][sector]
      for(const d of [-1,1]){
        const base=level(s)
        const valley=Math.max(0,Math.cos((s-45)*.019))*(d===1?1:.33)
        for(const layer of [0,1,2]){
          const u=s+rand()*8
          const scale=1+layer*.69
          const x=axis(u)+d*(19+rand()*13+layer*27)
          const y=base-7+(layer>0?5:0)+rand()**2*scale*(16-valley*11)-valley*7
          island(batch,rand,sector,x,y,u,scale*(4+rand()*6),y-base+43,false)
          if(rand()<.091&&valley<.4) island(batch,rand,sector,x,base+18+rand()*35,u,scale*(1.4+rand()*3),scale*(3+rand()*6),true)
        }
        if(rand()>.71&&valley<.68){
          const x=d*(14+rand()*7),h=5+rand()*33
          batch.prism(s,x,-13,2,h+13,3,'#2e233e',d*3)
          batch.prism(s,x+d*3,h-.9,2.02,.39,3.05,glow)
          batch.prism(s,x+d*3,h,.18,rand()*7+1,.2,'#35243b')
          batch.prism(s,x+d*2,h-7,.36,5,3.1,glow,d*.64)
        }
        batch.prism(s,d*8.11,-2,.42,3,.85,'#252437',d*.19)
        batch.prism(s,d*8.31,.7,.48,.19,.9,'#fff3b1')
        if(sector===1&&s%40===0)glacier(batch,s,d)
        if(sector===2&&s%70===0)deflector(batch,s,d)
        if(sector!==2&&(s+10)%90===0){
          batch.prism(s,10.6*d,-12,1.51,19,2,'#272338',-1.7*d)
          batch.prism(s,8.9*d,7,1.51,3,2,'#41374d',-2.1*d)
          batch.prism(s,6.8*d,9.97,6,1.25,2,'#28223a')
          batch.prism(s,7.8*d,8.24,.23,2.14,2.1,glow,-1.54*d)
          batch.prism(s,6*d,10.2,3.86,.35,2.07,'#fff3c1')
          batch.prism(s,9*d,1,.41,5.6,2.09,'#ffa94d',-.55*d)
          batch.prism(s,8.4*d,11.19,.14,2.7,.18,'#212234')
        }
      }
    }
    const mesh=batch.build();mesh.userData.distance=start;scene.add(mesh)
  }
}
export function world(scene:T.Scene,camera:T.PerspectiveCamera){
  const sky=backdrop(camera)
  const fog=new T.Fog(haze[0],17,162)
  scene.fog=fog
  const roadMat=new T.MeshBasicMaterial({map:asphalt(),side:T.DoubleSide})
  for(let base=-100;base<end+220;base+=100){
    const strip=new Batch(),xyz:number[]=[],uv:number[]=[],indices:number[]=[]
    for(let i=0;i<=100;i++){
      const s=i+base
      xyz.push(...point(s,-8).toArray(),...point(s,8).toArray())
      uv.push(0,s/24,1,s/24)
      if(i<100){
        const m=i*2
        indices.push(m,m+1,m+2,m+1,m+2,m+3)
        for(const d of [-1,1]){
          const face=(x:number,y:number,z:number,v:number,col:string)=>{
            strip.quad(point(s,x*d,y),point(s+1,x*d,y),point(s+1,z*d,v),point(s,z*d,v),col)
          }
          face(8,0,8,-1.5,'#211934')
          face(8,.43,8,.78,'#282539')
          face(7.994,.52,7.994,.65,s%6===0?'#633d57':'#66fff1')
          face(7.98,.78,8.54,.78,'#dfd5ba')
        }
      }
    }
    const geom=new T.BufferGeometry()
    geom.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
    geom.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
    geom.setIndex(indices)
    for(const mesh of [new T.Mesh(geom,roadMat),strip.build()]){
      mesh.userData.distance=base;scene.add(mesh)
    }
  }
  scenery(scene)
  const finish=new Batch()
  for(let i=0;i<18;i++)for(let j=0;j<3;j++)finish.prism(end+j*.82,(i-8.5)*.81,.015,.81,.016,.82,(i+j)%2?'#ffffee':'#121324')
  for(const d of [-1,1]){
    finish.prism(end,d*7.56,0,.65,8,1.4,'#fff6c0')
    finish.prism(end,d*7.56,0,.36,8,1.42,'#17ffd0')
  }
  finish.prism(end,0,7.52,15,.85,1.47,'#14f5cd')
  const flag=finish.build()
  flag.userData.distance=end
  scene.add(flag)
  const colors=haze.map(h=>new T.Color(h))
  return (s:number)=>{
    const phase=Math.min(2,Math.max(0,Math.floor((s+42)/(1200*speed))))
    const prev=Math.max(0,phase-1)
    const blend=Math.min(1,(s+42-phase*1200*speed)/84)
    sky(prev,phase,blend,camera.rotation.y,-camera.rotation.x)
    fog.color.copy(colors[prev]).lerp(colors[phase],blend)
    for(const obj of scene.children){
      const d=obj.userData.distance
      if(d!==undefined)obj.visible=d+100>=s-25&&d<s+183
    }
  }
}
