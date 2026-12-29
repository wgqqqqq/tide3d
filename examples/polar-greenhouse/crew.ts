import * as THREE from '@tide3d/three'
import {group,ball,box,beam,drum,shadow,luminous,iron,navy,gold,cyan,orange,silver,snow,cream,ice,red} from './art'
import {near, type State} from './station'

function engineer(scene:THREE.Scene) {
  const p=group(scene)
  const body=group(p)
  const hood=group(body,0,1.57,0)
  const jacket=new THREE.MeshLambertMaterial({color:0xff6928,emissive:0x892405})
  ball(body,jacket,0,.91,0,.43,.55,.31)
  drum(body,navy,0,.68,0,.402,.119).scale.z=.295
  drum(body,gold,0,.76,0,.412,.057).scale.z=.307
  ball(hood,jacket,0,.03,0,.456,.456,.42)
  ball(hood,0xffdfa1,0,.012,.15,.459,.399,.374)
  for(const side of [-1,1]){
    ball(hood,navy,side*.425,.003,.004,.073,.19,.141)
    ball(hood,gold,side*.471,.004,.003,.044,.136,.092)
  }
  ball(hood,navy,0,.034,.28,.41,.319,.29)
  ball(hood,0x14668d,0,.049,.33,.389,.277,.269)
  ball(hood,ice,.13,.147,.564,.095,.022,.011)
  box(hood,navy,0,.32,.36,.31,.138,.14)
  box(hood,cream,0,.33,.44,.225,.077,.034)
  drum(body,0xbc2c27,0,1.259,0,.416,.19).scale.z=.351
  const scarf=box(body,0xe72f27,-.403,1.13,-.31,.136,.64,.13)
  scarf.rotation.z=-.4
  box(body,navy,0,.99,-.32,.54,.69,.29)
  box(body,0xf7aa2e,0,1,-.452,.48,.59,.12)
  box(body,iron,0,1.11,-.524,.38,.22,.058)
  for(let i=-1;i<=1;i++) box(body,ice,i*.096,1.11,-.56,.06,.133,.02)
  box(body,silver,0,.84,-.53,.42,.055,.048)
  beam(body,navy,[.19,1.2,-.32],[.24,1.79,-.376],.035)
  ball(body,red,.24,1.79,-.376,.043)
  const limbs=[-1,1].map(side=>{
    const leg=group(p,.19*side,.63,0)
    drum(leg,navy,0,-.238,0,.154,.455)
    drum(leg,0xff9520,0,-.334,0,.161,.085)
    box(leg,iron,0,-.508,.041,.303,.221,.43)
    box(leg,navy,0,-.599,.041,.316,.064,.45)
    const arm=group(body,.41*side,1.172,0)
    arm.rotation.z=side*.22
    ball(arm,jacket,0,-.18,0,.181,.31,.195)
    drum(arm,0xf5e8b5,0,-.311,0,.167,.068)
    ball(arm,iron,0,-.482,.042,.153,.16,.19)
    return {leg,arm,side}
  })
  const shade=shadow(scene,0,0,.62)
  return (s:State)=>{
    p.position.set(s.x,.041,s.z)
    shade.position.set(s.x,.049,s.z)
    p.rotation.y=s.angle
    const stride=s.moving?Math.sin(s.stride):0
    body.position.y=.055*Math.abs(stride)+.017*Math.sin(s.tick*.058)
    hood.rotation.y=s.moving?0:.115*Math.sin(s.tick*.034)
    scarf.rotation.x=.51+.3*stride+Math.sin(s.tick*.2)*(s.storm?.4:.09)
    for(const {leg,arm,side} of limbs){
      leg.rotation.x=stride*.63*side
      arm.rotation.x=-stride*.59*side-(near(s)>=0?.58:.1)
    }
  }
}

function mechanic(scene:THREE.Scene) {
  const g=group(scene)
  ball(g,snow,0,0,0,.416,.373,.342)
  ball(g,navy,0,0,.19,.38,.244,.222)
  const rotors=[-1,1].map(side=>{
    ball(g,ice,.123*side,.006,.395,.047,.082,.025)
    box(g,iron,side*.41,0,0,.28,.09,.105)
    drum(g,cyan,side*.556,.11,0,.141,.237)
    const blade=box(g,navy,side*.556,.262,0,.543,.043,.083)
    return blade
  })
  ball(g,cream,0,.375,0,.078)
  const cargo=group(g,0,-.488,0)
  box(cargo,iron,0,0,0,.535,.303,.366)
  box(cargo,gold,0,0,.178,.441,.234,.053)
  box(cargo,cream,0,0,.214,.306,.096,.033)
  const pack=group(g,0,-.51,0)
  box(pack,navy,0,0,0,.55,.39,.4)
  box(pack,orange,0,0,.19,.49,.335,.073)
  box(pack,ice,0,0,.241,.25,.076,.025)
  box(pack,ice,0,0,.241,.076,.25,.025)
  const spark=luminous(0xafffff,3.1)
  const arc=beam(g,spark,[0,-.12,0],[-.64,-.3,-.26],.055)
  // Welding effects stay in world space so their endpoint touches the pipe.
  const torch=group(scene,-4,0,.5)
  const flash=ball(torch,spark,-.7,1.77,.38,.11)
  const weld=beam(torch,spark,[0,1.74,0],[-.72,1.77,.38],.049)
  const up=new THREE.Vector3(0,1,0), direction=new THREE.Vector3()
  const sparks=Array.from({length:10},(_,i)=>box(torch,i%3?cream:spark,0,0,0,.027,.11,.027))
  const shade=shadow(scene,0,0,.44)
  return (s:State)=>{
    const lift=Math.min(.75,Math.hypot(s.x-s.bx,s.z-s.bz)*-.7+1.66)
    g.position.set(s.bx,1.91+Math.max(0,lift)+.099*Math.sin(s.tick*.067),s.bz)
    g.rotation.y=.29*Math.cos(s.tick*.035)
    g.rotation.z=.074*Math.cos(s.tick*.056)
    shade.position.set(s.bx,.046,s.bz)
    pack.visible=s.emergency==='active'
    torch.visible=s.bot==='overhaul'
    if(torch.visible){
      const height=g.position.y-.16
      flash.scale.setScalar(.11+.036*Math.cos(s.tick*.92))
      weld.position.y=(height+1.77)/2
      weld.scale.y=Math.hypot(.72,height-1.77,.38)
      weld.quaternion.setFromUnitVectors(up,direction.set(-.72,1.77-height,.38).normalize())
      sparks.forEach((spark,i)=>{
        const age=((i*11+s.tick)%33)/33
        spark.position.set(-.7+age*Math.sin(i*8)*.68,1.77+age*(1.36-2.22*age),.38+age*.53)
        spark.rotation.z=2.2*Math.sin(i*9+age)
      })
    }
    cargo.visible=s.cargo>0
    arc.visible=s.bot==='weld'&&s.tick%5<3
    rotors.forEach((e,i)=>e.rotation.y=(i?1:-1)*s.tick*.47)
  }
}
export function crew(scene:THREE.Scene,camera:THREE.PerspectiveCamera){
  const player=engineer(scene),drone=mechanic(scene)
  return (s:State)=>{
    player(s)
    drone(s)
    // Keep player and work site in frame without changing input direction.
    const f=s.focus/45
    const blend=f*f*(3-2*f)
    const follow=s.x*.56,dist=12.42+(s.z-1)*.89
    const wideX=Math.min(follow,.32*Math.max(0,s.x-4))
    const wideZ=Math.max(dist,12+Math.max(0,s.x)*.385)
    const x=follow+blend*(wideX-follow),z=dist+blend*(wideZ-dist)
    camera.position.set(x,5.58,z)
    camera.lookAt(x,.83,z-23.62)
  }
}
