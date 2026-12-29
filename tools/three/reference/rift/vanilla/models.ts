import * as T from 'three'
import {sheet,texture,random} from './sky'
import {align,speed} from './world'
import {course,spacing, type Run} from './run'

const pi=Math.PI
type Obj=T.Object3D
const white='#ffeed6', light='#fffef5', dark='#141529',rim='#485063',orange='#ff481b',cherry='#c7231d',aqua='#54ffff'
function attach<O extends Obj>(parent:Obj,o:O,x=0,y=0,z=0){
  o.position.set(x,y,z);parent.add(o);return o
}
const unit=new T.BoxGeometry()
function bar(p:Obj,col:string,x:number,y:number,z:number,w:number,h:number,l:number){
  const o=attach(p,new T.Mesh(unit,new T.MeshBasicMaterial({color:col})),x,y,z)
  o.scale.set(w,h,l);return o
}
const halo=(()=>{
  const c=sheet(128,128)
  const g=c.createRadialGradient(64,64,0,64,64,64)
  g.addColorStop(0,'white');g.addColorStop(.24,'#ffffff99');g.addColorStop(.57,'#ffffff35');g.addColorStop(1,'#ffffff00')
  c.fillStyle=g;c.fillRect(0,0,128,128);return texture(c)
})()
function flare(p:Obj,x:number,y:number,z:number,col:string,w:number,h:number,strength:number){
  const o=attach(p,new T.Sprite(new T.SpriteMaterial({map:halo,color:col,blending:T.AdditiveBlending,transparent:true,opacity:strength,depthWrite:false})),x,y,z)
  o.scale.set(w,h,1);return o
}
function pool(p:Obj,x:number,y:number,z:number,col:string,w:number,l:number,alpha:number){
  const o=attach(p,new T.Mesh(new T.PlaneGeometry(w,l),
    new T.MeshBasicMaterial({map:halo,color:col,transparent:true,opacity:alpha,depthWrite:false,
      blending:col==='#000000'?T.NormalBlending:T.AdditiveBlending})),x,y,z)
  o.rotation.x=-pi/2
  return o
}
function hoop(p:Obj,color:string,r:number,width:number,x:number,y:number,z:number,n=32){
  return attach(p,new T.Mesh(new T.TorusGeometry(r,width,6,n),new T.MeshBasicMaterial({color})),x,y,z)
}
// Octagonal sections lofted along the vehicle's longitudinal axis.
type Section=[number,number,number,number,number]
function fairing(p:Obj,tint:string,rings:Section[]){
  const verts:number[]=[],colors:number[]=[]
  const sections=rings.map(([z,x,y,w,h])=>[[-.69,1],[.69,1],[1,.34],[1,-.38],[.67,-1],[-.67,-1],[-1,-.38],[-1,.34]].map(([u,v])=>[x+u*w,y+v*h,z]))
  function tri(a:number[],b:number[],c:number[],shade:number){
    verts.push(...a,...b,...c)
    const tintColor=new T.Color(tint).multiplyScalar(shade)
    for(let j=0;j<3;j++)colors.push(...tintColor.toArray())
  }
  for(let i=1;i<sections.length;i++){
    const a=sections[i-1],b=sections[i]
    for(let j=0;j<8;j++){
      const k=(j+1)%8
      const shade=[1,.75,.46,.26,.23,.3,.6,1.17][j]
      tri(a[j],a[k],b[j],shade);tri(b[j],a[k],b[k],shade*.96)
      if(i===1)tri(a[0],a[j],a[k],.52)
      if(i===sections.length-1)tri(b[0],b[j],b[k],.47)
    }
  }
  const g=new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(verts,3));g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  return attach(p,new T.Mesh(g,new T.MeshBasicMaterial({side:T.DoubleSide,vertexColors:true})))
}
function engine(p:Obj,x:number,y:number,z:number,r:number){
  const nozzle=attach(p,new T.Group(),x,y,z)
  const drum=attach(nozzle,new T.Mesh(new T.CylinderGeometry(r*.91,r,.21,12),new T.MeshBasicMaterial({color:'#171e39'})))
  drum.rotation.x=pi/2
  hoop(nozzle,rim,r*.91,r*.12,0,0,.06,12)
  hoop(nozzle,aqua,r*.74,r*.067,0,0,.113,12)
  hoop(nozzle,'#167faf',r*.48,r*.179,0,0,.122,12)
  hoop(nozzle,light,r*.32,r*.164,0,0,.13,12)
  const jet=attach(nozzle,new T.Group(),0,0,.16)
  for(const [i,tint] of [aqua,'#cfffff',light].entries()){
    const h=r*(6-i*2.35)
    const jetmesh=attach(jet,new T.Mesh(new T.ConeGeometry(r*(.54-i*.065),h,12),
      new T.MeshBasicMaterial({color:tint,transparent:true,depthWrite:false,opacity:.27+i*.24,blending:T.AdditiveBlending})),0,0,h/2)
    jetmesh.rotation.x=pi/2
  }
  flare(nozzle,0,0,.24,'#29eaff',r*6.4,r*5.2,.82)
  flare(nozzle,0,0,.27,aqua,r*12,r*.69,.63)
  flare(jet,0,0,.07,'#fffef4',r*2,r*2,.9)
  return jet
}
function racer(){
  const car=new T.Group(),jets:T.Group[]=[]
  fairing(car,dark,[[-2.96,0,-.13,.09,.08],[-1.1,0,0,.77,.2],[.79,0,.02,1.35,.23],[1.73,0,.04,.62,.28]])
  fairing(car,white,[[-2.94,0,-.09,.08,.1],[-1.09,0,.12,.65,.24],[.5,0,.18,.82,.31],[1.53,0,.1,.64,.24]])
  fairing(car,orange,[[-2.99,0,.014,.03,.03],[-1,0,.355,.17,.031],[1.3,0,.4,.17,.03]])
  fairing(car,'#172538',[[-1.69,0,.249,.19,.1],[-.4,0,.42,.53,.4],[.31,0,.431,.49,.415],[1.11,0,.31,.28,.16]])
  fairing(car,'#336788',[[-1.56,0,.32,.17,.087],[-.54,0,.606,.385,.227],[.21,0,.68,.377,.18],[.77,0,.518,.31,.075]])
  fairing(car,'#7be6f2',[[-1.38,-.07,.464,.06,.008],[-.43,-.13,.84,.09,.006],[.15,-.18,.862,.051,.006]])
  fairing(car,orange,[[.39,0,.639,.47,.15],[.79,0,.56,.47,.12],[1.66,0,.27,.37,.112]])
  for(let i=0;i<4;i++){
    const vent=bar(car,dark,0,.684-i*.073,.8+i*.19,.59-i*.05,.043,.108)
    vent.rotation.x=.354
  }
  fairing(car,dark,[[1.4,0,.095,.6,.29],[1.79,0,.06,.49,.25]])
  jets.push(engine(car,0,.03,1.81,.247))
  for(const d of [-1,1]){
    const wing=attach(car,new T.Group())
    wing.scale.x=d
    fairing(wing,orange,[[-1.76,.71,-.03,.045,.048],[.65,1.08,.12,.62,.105],[1.38,1.16,.036,.59,.08]])
    fairing(wing,rim,[[.16,.79,.13,.21,.06],[1.21,.9,.1,.4,.075],[1.76,.83,-.03,.31,.087]])
    fairing(wing,dark,[[-1.51,1.09,-.023,.081,.092],[-.06,1.24,-.006,.34,.23],[1.65,1.31,.061,.376,.351],[2.02,1.31,.064,.341,.32]])
    fairing(wing,white,[[-1.73,1.05,.04,.071,.04],[-.53,1.2,.126,.222,.185],[.81,1.31,.208,.378,.232],[1.57,1.31,.25,.394,.197],[1.89,1.31,.176,.34,.186]])
    fairing(wing,orange,[[-1.82,1.06,.085,.052,.025],[-.53,1.26,.312,.081,.021],[.91,1.4,.443,.139,.024],[1.62,1.42,.44,.129,.023],[1.93,1.42,.328,.099,.044]])
    fairing(wing,cherry,[[.05,1.51,.169,.077,.04],[1.53,1.68,.255,.092,.19],[1.98,1.64,.227,.043,.13]])
    fairing(wing,orange,[[.54,1.47,.394,.032,.048],[1.39,1.61,.718,.075,.34],[1.73,1.65,.713,.054,.362],[1.9,1.69,.927,.02,.18]])
    fairing(wing,dark,[[1.36,1.625,.983,.085,.08],[1.94,1.69,1.067,.051,.065]])
    bar(wing,light,1.67,1.064,1.903,.077,.084,.117)
    bar(wing,rim,.84,.277,1.205,.117,.131,1)
    bar(wing,'#ff2b08',.83,.209,1.738,.448,.07,.121)
    bar(wing,'#ffb18b',.83,.216,1.802,.397,.03,.01)
    flare(wing,.83,.209,1.84,'#ff3415',1.1,.36,.85)
    for(let i=0;i<3;i++)bar(wing,dark,1.164,.457,.934+i*.175,.216,.021,.073)
    jets.push(engine(wing,1.31,.063,2.027,.332))
    const stabilizer=bar(wing,white,1.715,.057,1.39,.54,.117,.58)
    stabilizer.rotation.y=-.42
    stabilizer.rotation.z=.22
    bar(wing,aqua,1.95,.09,1.615,.091,.055,.23)
  }
  return {car,jets}
}
function core(p:Obj,lane:number,unstable:boolean){
  const pos=lane*spacing,group=attach(p,new T.Group(),pos,unstable?2.48:1.44,0)
  pool(p,pos,.054,0,'#ffce2a',4,5,.75)
  hoop(group,'#ff9812',.88,.137,0,0,0,6)
  hoop(group,'#fff5b2',.89,.066,0,0,.11,6)
  const gem=attach(group,new T.Mesh(new T.OctahedronGeometry(.64),new T.MeshBasicMaterial({color:'#ffce15'})))
  gem.scale.set(.73,1.05,.73)
  const facets=new T.LineSegments(new T.EdgesGeometry(gem.geometry),new T.LineBasicMaterial({color:'#ffffd1'}))
  gem.add(facets)
  flare(group,0,0,0,'#ffdb22',4.4,4.4,.84)
  flare(group,0,0,.69,'#fff2b0',1.1,1.1,.82)
  return (t:number)=>{gem.rotation.y=t*.056;group.rotation.z=t*.015;group.position.y=(unstable?2.48:1.44)+Math.sin(t*.061)*.18}
}
function hazard(p:Obj,lane:number,mine:boolean){
  const x=spacing*lane
  const group=attach(p,new T.Group(),x,mine?1.14:0)
  const glow=pool(p,x,.05,0,'#ff0a29',5,7,.7)
  for(let i=1;i<=4;i++)bar(p,'#ff4256',x,.036,i*1.11,3.9,.032,.11)
  if(mine){
    attach(group,new T.Mesh(new T.IcosahedronGeometry(.88),new T.MeshBasicMaterial({color:'#290d27'})))
    for(let i=0;i<8;i++){
      const a=pi*i/4
      attach(group,new T.Mesh(new T.ConeGeometry(.25,.78,5),new T.MeshBasicMaterial({color:'#ff1d34'})),Math.sin(-a),Math.cos(a),0).rotation.z=a
    }
    hoop(group,'#ff263d',.584,.091,0,0,.706,8)
    hoop(group,'#ffdad5',.451,.049,0,0,.826,8)
    flare(group,0,0,.96,'#ff0931',2.65,2.65,1.35)
  }else{
    for(const d of [-1,1]){
      bar(group,dark,d*1.84,1.11,0,.38,2.22,.63)
      bar(group,'#ff3155',d*1.84,1.21,.325,.23,2.17,.06)
      bar(group,'#fff5df',d*1.84,2.07,.37,.18,.22,.066)
    }
    for(const y of [.48,1.23]){
      bar(group,'#ff1339',0,y,0,3.7,.276,.21)
      bar(group,'#fff3d0',0,y,.11,3.7,.09,.025)
      flare(group,0,y,.24,'#ff1430',6,1.84,1)
    }
  }
  return (t:number)=>{if(mine)group.rotation.z=t*.04;glow.material.opacity=.65+Math.sin(t*.224)*.28}
}
export function objects(scene:T.Scene){
  const rows=course.map(([tick,row])=>{
    const g=attach(scene,new T.Group())
    align(g,tick*speed,0,0)
    const animate:((t:number)=>void)[]=[]
    for(let i=0;i<3;i++){
      if('CB'.includes(row[i]))animate.push(core(g,i-1,row[i]==='B'))
      if('XmB'.includes(row[i]))animate.push(hazard(g,i-1,row[i]==='m'))
    }
    return {tick,g,animate}
  })
  const frame=attach(scene,new T.Group()),{car,jets}=racer()
  const moteRand=random(3442)
  const motes=new T.InstancedMesh(unit,new T.MeshBasicMaterial({color:'#ffefd9',transparent:true,opacity:.64,depthWrite:false}),126)
  motes.frustumCulled=false
  scene.add(motes)
  const dummy=new T.Object3D()
  const dust=Array.from({length:motes.count},(_,i)=>({
    x:(i%2?1:-1)*(6.2+10*moteRand()),height:moteRand()*9,seed:moteRand(),width:.014+moteRand()*.038
  }))
  frame.add(car)
  pool(frame,0,.054,0,'#000000',6.2,8,.95)
  for(const i of [-1,1])pool(frame,1.3*i,.078,1.93,'#00bcff',2.9,6,.58)
  const veil=attach(frame,new T.Group(),0,.76,0)
  veil.scale.set(2.34,1.58,3)
  attach(veil,new T.Mesh(new T.IcosahedronGeometry(1,1),new T.MeshBasicMaterial({color:aqua,transparent:true,opacity:.22,wireframe:true,depthWrite:false})))
  attach(veil,new T.Mesh(new T.IcosahedronGeometry(1,3),new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,
    vertexShader:'varying float edge; void main(){vec4 p=modelViewMatrix*vec4(position,1.);edge=1.-abs(dot(normalize(normalMatrix*normal),normalize(p.xyz)));gl_Position=projectionMatrix*p;}',
    fragmentShader:'varying float edge;void main(){gl_FragColor=vec4(.19,.89,1.,.82*pow(edge,2.)+.036);}'
  })))
  const rand=random(876)
  const debris=Array.from({length:44},()=>{
    const obj=bar(scene,white,0,0,0,.057,.062,.43)
    return {obj,dx:rand()*2-1,dy:rand()*1.04,dz:rand()*2-1}
  })
  return (r:Run)=>{
    const t=r.tick,s=t*speed
    for(const row of rows){
      row.g.visible=row.tick>t&&row.tick<t+272
      if(row.g.visible)for(const fn of row.animate)fn(t)
    }
    motes.visible=r.phase!=='ready'
    for(let i=0;i<dust.length;i++){
      const {x,height,seed,width}=dust[i]
      const dist=((66*seed-s%66+66)%66)-7
      align(dummy,s+dist,x,height)
      dummy.scale.set(width,width,width*(r.sector===2?1.5:19))
      dummy.updateMatrix()
      motes.setMatrixAt(i,dummy.matrix)
    }
    motes.instanceMatrix.needsUpdate=true
    align(frame,s,r.position*spacing,0)
    car.position.y=.8+.046*Math.sin(t*.119)
    car.rotation.z=-r.drift*4.15
    car.rotation.y=-r.drift*2.36
    car.rotation.x=.012*Math.sin(t*.087)
    jets.forEach((j,i)=>j.scale.z=(r.phase==='ready'?.28:1.16)+.15*Math.sin(t*.55+i))
    veil.visible=r.shield>0;veil.rotation.z=.02*Math.sin(t*.03)
    const age=r.age
    for(const {obj,dx,dy,dz} of debris){
      obj.visible=age<24
      if(obj.visible){
        align(obj,s+dz*age*.36,spacing*r.position+dx*(age*.22+.5),.5+dy*age*.23)
        obj.scale.z=.39+.037*age
        obj.rotation.z=dz*age*.144;obj.rotation.x=dy*.72;obj.rotation.y+=dx*.74
        obj.material.color.set(r.effect==='hurt'?'#ff4b37':r.effect==='block'?aqua:'#ffe75a')
      }
    }
  }
}
