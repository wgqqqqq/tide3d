import * as THREE from '@tide3d/three'
import type {State} from './station'
import {stations} from './station'
import {group,shape,ball,box,beam,drum,shadow,batch,lamp,luminous,rng,tau,cone,crystal,iron,navy,gold,cyan,orange,silver,snow,cream,ice,red} from './art'

function glasshouse(scene:THREE.Scene) {
  const glass=group(scene,0,0,stations[2].z)
  shadow(glass,0,0,4.6)
  const shell=group(glass)
  const random=rng(736)
  const wall=new THREE.MeshBasicMaterial({color:0xff9a22,transparent:true,opacity:.19,depthWrite:false,side:THREE.DoubleSide})
  const core=luminous(0xff993f,1.6)
  drum(shell,iron,0,.27,0,3.94,.52)
  drum(shell,core,0,.56,0,3.87,.13)
  drum(shell,orange,0,.72,0,3.88,.2)
  drum(shell,wall,0,1.77,0,3.8,2)
  drum(shell,iron,0,2.83,0,3.95,.2)
  drum(shell,snow,0,2.98,0,3.98,.12)
  drum(shell,core,0,2.64,0,3.8,.11)
  const roof=new THREE.CylinderGeometry(1.1,3.9,1.83,16,1,true)
  shape(shell,roof,wall,0,3.93,0)
  drum(shell,navy,0,4.87,0,1.24,.17)
  drum(shell,core,0,5.08,0,1.1,.32)
  drum(shell,iron,0,5.31,0,1.26,.14)
  drum(shell,snow,0,5.42,0,1.26,.09)
  drum(shell,silver,0,5.78,0,.038,.68)
  ball(shell,red,0,6.12,0,.092)
  for(let i=0;i<16;i++) {
    const g=group(shell)
    g.rotation.y=i/16*tau
    box(g,iron,0,1.72,3.8,.126,2.23,.19)
    box(g,orange,0,1.09,3.87,.17,.46,.12)
    box(g,cream,0,2.44,3.93,.065,.28,.052)
    beam(g,iron,[0,3,3.92],[0,4.87,1.08],.132)
    if(i%2===0) beam(g,core,[0,3.14,3.65],[0,4.52,1.5],.037)
    if(i%2===1) {
      box(g,gold,0,2.23,3.08,.05,1,.054)
      drum(g,navy,0,1.99,3.08,.22,.14)
      drum(g,cream,0,1.88,3.08,.17,.1)
    }
    if(i===0) continue
    for(let k=0;k<2;k++) {
      const x=k?.39:-.39,h=.38+random()*1.08
      drum(g,0x446231,x,.8+h*.5,3.24,.044,h)
      for(let j=0;j<5;j++) {
        const side=j%2?1:-1
        shape(g,crystal,[0x9ee53d,0x13cd6e,0x6ee14e][j%3],x+.15*side,.84+j*h/5,3.28,.29,.14,.19).rotation.z=side*.44
      }
      ball(g,random()<.5?orange:gold,x,.8+h,3.24,.12)
    }
  }
  // A bright nursery behind the outer ring of plants.
  drum(shell,core,0,1.7,0,2.74,2.34)
  shape(shell,new THREE.CylinderGeometry(.88,2.87,1.73,16),core,0,3.57,0)
  box(shell,navy,0,1.36,3.84,1.85,2.71,.43)
  for(const side of [-1,1]) {
    box(shell,0x56788d,.384*side,1.16,4.1,.715,2.18,.085)
    box(shell,core,.384*side,1.52,4.15,.49,.8,.056)
    box(shell,gold,.87*side,1.16,4.13,.095,2.25,.13)
    box(shell,iron,.384*side,.46,4.17,.51,.25,.043)
  }
  box(shell,cream,0,2.45,4.09,1.31,.09,.1)
  box(shell,iron,0,.093,4.16,2.03,.18,.57)
  box(shell,snow,0,.16,4.37,2,.05,.17)
  batch(shell)
  const porch=lamp(glass,0xff9443,0,2.29,4.78,19,8)
  lamp(glass,0xffab36,-2.6,2.18,1,12,6)
  lamp(glass,0xffab36,2.6,2.18,1,12,6)
  return (s:State)=>{
    const lit=s.heat<=0?0:s.heat<22?.38+.24*Math.sin(s.tick*.16):1
    core.color.setHex(s.heat<=0?0x70a3ca:0xff9026).multiplyScalar(.38+1.5*lit)
    wall.color.setHex(s.heat<=0?0x73cdff:0xffb643)
    porch.intensity=16*lit+2
  }
}

// Swap only the obstructing machine's materials. Shared paints keep their
// original settings on the character and on other assemblies.
function cutaway(root:THREE.Group) {
  const swap: (()=>void)[]=[]
  let hidden=false
  root.traverse(node=>{
    if(!(node instanceof THREE.Mesh)||node.material.transparent) return
    const solid=node.material
    const faded=solid.clone()
    faded.transparent=true
    faded.opacity=.095
    faded.depthWrite=false
    swap.push(()=>{node.material=hidden?faded:solid})
  })
  return (s:State)=>{
    const behind=s.z<root.position.z-.3&&Math.abs(s.x-root.position.x)<1.98
    if(hidden!==behind) {
      hidden=behind
      for(const flip of swap) flip()
    }
  }
}

function heater(scene:THREE.Scene) {
  const g=group(scene,stations[0].x,0,stations[0].z)
  g.rotation.y=.42
  shadow(g,0,0,1.77)
  const band=luminous(0xfe5932),lights=group(g)
  drum(g,iron,0,.19,0,1.23,.38)
  drum(g,orange,0,.41,0,1.08,.13)
  drum(g,navy,0,1.35,0,.93,1.81)
  for(let j=0;j<5;j++) drum(lights,band,0,.72+j*.305,0,.96,.146)
  for(let i=0;i<8;i++){
    const ribs=group(g)
    ribs.rotation.y=tau*(i+.5)/8
    box(ribs,orange,0,1.36,.968,.2,1.83,.16)
    box(ribs,silver,0,.55,.968,.22,.2,.19)
  }
  drum(g,iron,0,2.34,0,1.15,.29)
  drum(g,orange,0,2.55,0,1.08,.13)
  drum(g,snow,0,2.68,0,1.08,.13)
  for(let i=0;i<2;i++){
    const x=i===0?-.5:.48
    drum(g,navy,x,2.86,-.32,.245,.57)
    drum(g,silver,x,3.15,-.32,.185,.62)
    drum(g,iron,x,3.49,-.32,.26,.16)
    drum(g,band,x,3.56,-.32,.165,.03)
  }
  box(g,navy,0,1.29,1.09,.92,.87,.28)
  box(g,orange,0,1.29,1.24,.8,.74,.057)
  for(const x of [-.2,0,.2]) {
    box(g,cream,x,1.29,1.28,.073,.4,.04).rotation.z=-.19
  }
  const spill=lamp(g,0xff8730,.65,1.36,1.3,3,5)
  const steam=Array.from({length:9},(_,i)=>ball(g,
    new THREE.MeshBasicMaterial({color:0xbcdeee,transparent:true,opacity:.34-i*.024,depthWrite:false}),0,0,0,.12))
  const visibility=cutaway(g)
  return (s:State)=>{
    visibility(s)
    const lit=s.integrity>0
    band.color.setHex(lit?0xff9028:0x764035).multiplyScalar(lit?2.6+.5*Math.sin(s.tick*.09):1)
    const pulse=Math.max(0,1-(s.tick-s.lastRepair)/150)
    const welding=s.bot==='overhaul'
    spill.color.setHex(welding?0x72faff:0xff8730)
    spill.intensity=welding?13+4*Math.sin(s.tick*.19):(lit?10:2)+17*pulse
    if(pulse>0) band.color.setHex(0xffcb4d).multiplyScalar(2.5+pulse*2)
    steam.forEach((p,i)=>{
      p.visible=lit
      const f=((s.tick+9*i)%81)/81
      p.position.set((i%2?.48:-.5)+f*f,3.61+f*1.42,-.32)
      p.scale.setScalar(.08+.2*f)
    })
  }
}

function drill(scene:THREE.Scene) {
  const g=group(scene,stations[1].x,0,stations[1].z)
  g.rotation.y=-.42
  shadow(g,0,0,1.77)
  const band=luminous(0x207f90)
  drum(g,navy,0,.18,0,1.26,.36)
  drum(g,cyan,0,.42,0,1.18,.15)
  for(const side of [-1,1]) {
    box(g,iron,side,1.7,0,.32,2.72,.75)
    box(g,cyan,side,1.87,.39,.24,1.68,.15)
    box(g,band,side,1.94,.48,.085,1.19,.04)
    box(g,navy,side,.78,0,.48,.65,.92)
    beam(g,silver,[side,.62,-.97],[side,1.72,0],.16)
  }
  const rotor=group(g)
  drum(rotor,silver,0,1.57,0,.25,2.25)
  for(let i=0;i<4;i++){
    const section=shape(rotor,cone,i%2?cyan:snow,0,.83+i*.46,0,.61,.4,.61)
    section.rotation.x=Math.PI
    section.rotation.z=.24
  }
  for(const side of [-1,1]) {
    box(g,navy,side*.96,.635,.715,.406,.57,.23)
    box(g,gold,side*.96,.763,.851,.395,.118,.07)
    box(g,silver,side,2.83,.374,.38,.135,.15)
  }
  box(g,navy,0,3.062,0,2.53,.4,1.25)
  box(g,cyan,0,3.13,.61,2.45,.22,.1)
  box(g,snow,0,3.32,0,2.47,.15,1.24)
  for(let k=-1;k<=1;k++) {
    beam(g,navy,[k*.45-.136,3.18,.711],[k*.45,3.052,.711],.06)
    beam(g,navy,[k*.45+.136,3.18,.711],[k*.45,3.052,.711],.06)
  }
  drum(g,navy,0,3.57,0,.45,.36)
  drum(g,band,0,3.83,0,.29,.25)
  drum(g,iron,0,3.99,0,.36,.09)
  for(let i=-2;i<=2;i++) box(g,gold,i*.27,.67,1.06,.16,.21,.075).rotation.z=-.3
  const spill=lamp(g,0x33f1ff,-.45,1.51,.94,3,5)
  const visibility=cutaway(g)
  return (s:State)=>{
    visibility(s)
    band.color.setHex(s.mine?0x4dffcc:0x266376).multiplyScalar(s.mine?2:1)
    rotor.rotation.y=s.mine?s.tick*.088:0
    rotor.position.y=s.mine?.13*Math.sin(s.tick*.125):0
    spill.intensity=s.mine?9:2
  }
}

export function facility(scene:THREE.Scene) {
  const conservatory=glasshouse(scene),boiler=heater(scene),mine=drill(scene)
  const route=group(scene)
  for(let i=0;i<8;i++) {
    const z=.13-i*.398
    box(route,0x768ba5,0,.015,z,1.8,.03,.35)
    for(const side of [-1,1]) {
      box(route,side===-1?cream:ice,side*.87,.035,z,.056,.02,.18)
    }
  }
  for(const side of [-1,1]) {
    for(let i=0;i<10;i++){
      const x=side*(1.1+i*.33)
      box(route,side===-1?orange:0x13879c,x,.018,1,.21,.04,.125)
    }
    for(const z of [-2.1,3.8]) {
      drum(route,navy,side*8.8,.44,z,.094,.86)
      drum(route,ice,side*8.8,.99,z,.11,.22)
    }
  }
  batch(route)
  return (s:State)=>{
    boiler(s)
    mine(s)
    conservatory(s)
  }
}
