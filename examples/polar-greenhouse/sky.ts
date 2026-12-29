import * as THREE from '@tide3d/three'
import { fronts, type State } from './station'
import {group,shape,box,beam,drum,ball,luminous,rng,cone,crystal,batch,iron,navy,silver,snow,orange,ice,red,tau,place} from './art'

function skyCurtain(scene:THREE.Scene) {
  const w=292,h=64
  const cloth=new THREE.PlaneGeometry(186,47,w,h)
  const pos=cloth.attributes.position, colors:number[]=[]
  const random=rng(97)
  for(let i=0;i<=h;i++) {
    for(let j=0;j<=w;j++) {
      const x=pos.getX(i*(w+1)+j)
      const y=pos.getY(i*(w+1)+j)+16
      const sea=new THREE.Color(0x091431)
      sea.lerp(new THREE.Color(0x2d6599),Math.exp(-Math.pow((y-6)/7,2)))
      sea.lerp(new THREE.Color(0xffa1a0),.52*Math.exp(-Math.pow((y-4.6)/3.5,2)))
      for(let k=0;k<2;k++) {
        const xx=x+k*22
        const edge=12.6+2.6*Math.sin(xx*.11)+1.6*Math.cos(xx*.17)+.55*Math.sin(xx*.31)+k*5
        const dy=y-edge
        const mix=.6+.14*Math.sin(1.93*x)+.17*Math.sin(5.7*x)+.08*random()
        const strength=(dy>0?Math.exp(-dy/4.6):Math.exp(dy/.65)) *mix
        const aurora=new THREE.Color(k?0x995bff:0x22ffd0)
        sea.add(aurora.multiplyScalar(strength*(k?.52:1)))
      }
      colors.push(sea.r,sea.g,sea.b)
    }
  }
  cloth.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  const sky=new THREE.MeshBasicMaterial({vertexColors:true,fog:false})
  const curtain=shape(scene,cloth,sky,0,16,-80)
  const stars=group(scene)
  const star=luminous(0xe1f5ff,1.3)
  star.fog=false
  for(let i=0;i<260;i++){
    const r=.015+random()**3*.077
    shape(stars,crystal,star,random()*100-50,7+random()*16,-59,r,r,r)
  }
  const moon=luminous(0xdefff5,1.2)
  moon.fog=false
  ball(stars,moon,18.2,12.7,-47,1.42)
  for(let i=1;i<4;i++) {
    const halo=new THREE.MeshBasicMaterial({color:0x8ae4fa,fog:false,transparent:true,opacity:.06,depthWrite:false})
    shape(stars,new THREE.CircleGeometry(1.42+i*.37,36),halo,18.2,12.7,-47.1)
  }
  batch(stars)
  return {curtain,sky,stars}
}

function wilderness(scene:THREE.Scene) {
  const random=rng(825)
  const landscape=group(scene)
  const peak=new THREE.ConeGeometry(1,1,6)
  for(let i=0;i<34;i++){
    const x=random()*84-42,z=-28-random()*20
    const h=4+random()*6+3*Math.sin(x*.29),w=6+random()*8
    const g=group(landscape,x,-.2,z)
    g.rotation.y=random()*tau
    g.rotation.z=random()*.48-.24
    shape(g,peak,0x385c8f,0,h*.5,0,w,h,w*.8)
    const cap=.17+random()*.27
    shape(g,peak,0xa7d9ff,0,h*(1-cap*.5)+.17,0,w*cap+.26,h*cap,w*.8*cap+.26)
  }
  for(let i=0;i<118;i++){
    const x=(i%2?1:-1)*(6+random()*22),z=-2-random()*24
    const h=1.4+random()*4
    if(Math.abs(x)<12&&z>-10) continue
    const tree=group(landscape,x,0,z)
    tree.scale.setScalar(h)
    for(let j=0;j<3;j++) {
      const r=.245-j*.049
      shape(tree,cone,0x173453,0,.27+.23*j,0,r,.56,r)
      shape(tree,cone,0x99cdef,0,.355+.23*j,0,r*.94,.47,r*.94)
    }
  }
  for(let i=0;i<140;i++) {
    const x=random()*55-27,z=random()*24-18
    if(Math.abs(x)<9.7&&z>-9) continue
    const r=.25+random()*2.4
    shape(landscape,crystal,0xc7e4ff,x,-.06,z,r,r*.5,r*.75).rotation.y=random()*6
  }
  batch(landscape)
}

function beacon(scene:THREE.Scene) {
  const tower=group(scene,-9.5,0,-10)
  for(let i=0;i<4;i++){
    const g=group(tower)
    g.rotation.y=i*tau/4
    beam(g,silver,[.86,0,.86],[.32,6,.32],.13)
    for(let j=0;j<4;j++) {
      const w=.86-.135*j
      beam(g,j%2?orange:navy,[-w,j*1.5,w],[w-.135,j*1.5+1.5,w-.135],.1)
      box(g,iron,0,j*1.5,w,w*2,.11,.1)
    }
  }
  drum(tower,navy,0,5.95,0,.87,.28)
  drum(tower,red,0,6.35,0,.32,.69)
  drum(tower,navy,0,6.77,0,.6,.18)
  drum(tower,silver,0,7.32,0,.03,1.2)
  box(tower,orange,0,.6,0,2,1.2,2)
  box(tower,ice,0,1.05,1.03,1.35,.1,.1)
  const pulse=luminous(0xff4630,3.2)
  ball(tower,pulse,0,7.94,0,.14)
  return pulse
}

function snowfield(scene:THREE.Scene){
  const random=rng(66)
  const field=new THREE.PlaneGeometry(120,96,96,80)
  const v=field.attributes.position
  const data:number[]=[]
  for(let i=0;i<v.count;i++) {
    const x=v.getX(i),z=-v.getY(i)
    const a=Math.max(0,Math.max(Math.abs(x)-9,Math.abs(z)-10))
    v.setZ(i,Math.min(1,a/3)*(random()*.4+.17*Math.sin(x+z)))
    const c=new THREE.Color(0xa5c7eb).lerp(new THREE.Color(0xd1eeff),random()*.68)
    data.push(c.r,c.g,c.b)
  }
  field.setAttribute('color',new THREE.Float32BufferAttribute(data,3))
  field.computeVertexNormals()
  const ground=shape(scene,field,new THREE.MeshLambertMaterial({vertexColors:true}),0,0,0)
  ground.rotation.x=-Math.PI/2
  ground.castShadow=false
  ground.receiveShadow=true
  const drifts=group(scene)
  for(let i=0;i<215;i++){
    const x=random()*22-11,z=random()*15-9
    const r=.012+random()**3*.08
    shape(drifts,crystal,0xe4f6ff,x,.009,z,r*2,r*.45,r)
  }
  for(const side of [-1,1]) {
    for(let k=0;k<6;k++) {
      const x=side*(3+k*1.14),z=-4.98
      drum(drifts,iron,x,.35,z,.065,.7)
      drum(drifts,k%2?orange:ice,x,.74,z,.082,.13)
      if(k>0) box(drifts,silver,x-side*.57,.46,z,1.14,.052,.067)
    }
  }
  batch(drifts)
}

function flakes(scene:THREE.Scene) {
  const random=rng(100)
  const geom=new THREE.BufferGeometry()
  const xyz:number[]=[],ids:number[]=[]
  for(let i=0;i<1850;i++) {
    const x=random()*38-19,y=random()*14,z=random()*32-20
    const size=.008+random()*.019
    xyz.push(x-size,y,z,x+size,y,z,x+.4*size,y+size*2,z)
    ids.push(i*3,i*3+1,i*3+2)
  }
  geom.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3))
  geom.setIndex(ids)
  const material=new THREE.MeshBasicMaterial({color:0xe8fdff,transparent:true,opacity:.68,depthWrite:false,side:THREE.DoubleSide})
  const clouds=[shape(scene,geom,material,0,0,0),shape(scene,geom,material,0,0,0)]
  return (t:number,wind:number)=>{
    geom.setDrawRange(0,1470+3*Math.floor(wind*1360))
    clouds[0].position.y=-(t*2.3%14)
    clouds[1].position.y=clouds[0].position.y+14
    for(const c of clouds){
      c.rotation.z=.14+wind*.39
      c.position.x=-c.position.y*Math.tan(c.rotation.z)
    }
  }
}

export function landscape(scene:THREE.Scene) {
  const {curtain,sky,stars}=skyCurtain(scene)
  wilderness(scene)
  const beaconLight=beacon(scene)
  snowfield(scene)
  const dawnMist=new THREE.Color(0xffc5aa), dawnSun=new THREE.Color(0xffc087)
  const winter=new THREE.Color(0x86a9c6)
  const snowing=flakes(scene)
  scene.background=new THREE.Color(0x223f63)
  const fog=new THREE.Fog(0x26497a,13,68)
  scene.fog=fog
  const ambient=new THREE.HemisphereLight(0xb3d2ff,0x816baf,1.05)
  scene.add(ambient)
  const key=place(scene,new THREE.DirectionalLight(0xb3daff,1.65),-9,14,-8)
  place(scene,new THREE.DirectionalLight(0xffe4ca,.76),2,3,9)
  key.castShadow=true
  key.shadow.mapSize.set(1024,1024)
  Object.assign(key.shadow.camera,{left:-13,right:13,top:13,bottom:-13,near:.3,far:45})
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.bias=-.0006
  return (s:State)=>{
    const t=s.tick/60
    const dawn=Math.max(0,(t-172)/8)
    let wind=0
    for(const [start,end] of fronts) {
      wind=Math.max(wind,Math.min(1,1+(t-start)/2,1+(end-t)/2))
    }
    fog.near=13-3*wind
    fog.far=68-38*wind
    fog.color.setHex(0x26497a).lerp(winter,wind).lerp(dawnMist,dawn)
    curtain.position.x=2*Math.sin(t*.18)
    sky.color.setRGB(1+dawn*1.8,1+dawn*.27,1)
    sky.fog=wind>.82
    stars.visible=wind<.78
    key.intensity=1.65-.99*wind+dawn
    key.color.setHex(0xb3daff).lerp(dawnSun,dawn)
    beaconLight.color.setHex(0xff3322).multiplyScalar(2+1.8*Math.sin(t*5))
    snowing(t,wind)
  }
}
