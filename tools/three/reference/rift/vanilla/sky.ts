import * as T from 'three'

export function random(seed:number){
  return ()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
}
export function sheet(w:number,h:number){
  const c=document.createElement('canvas');c.width=w;c.height=h
  return c.getContext('2d')!
}
export function texture(c:CanvasRenderingContext2D){
  const t=new T.CanvasTexture(c.canvas)
  t.colorSpace=T.SRGBColorSpace
  return t
}

export const haze=['#ffad81','#7ad4e0','#db76bf']
const palettes=[
  ['#221842','#713764','#ff8766','#ffe994','#ffbd63','#ff8267','#b84d6e','#ffdcc9'],
  ['#061536','#183e80','#55c1e3','#ccfff8','#b8f4ff','#81d3ee','#3587ba','#ebf9f8'],
  ['#190e35','#502080','#cf4183','#ffb091','#ffad87','#da567e','#872875','#ffbfdd']
]

function panorama(phase:number){
  const c=sheet(2048,1280),rand=random(442+phase)
  const [top,mid,low,sun,rim,planet,shade,cloud]=palettes[phase]
  const sky=c.createLinearGradient(0,0,0,680)
  sky.addColorStop(0,top);sky.addColorStop(.36,mid);sky.addColorStop(.77,low);sky.addColorStop(.97,sun)
  c.fillStyle=sky;c.fillRect(0,0,2048,1280)
  function circle(x:number,y:number,r:number,fill:string|CanvasGradient){
    c.fillStyle=fill;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()
  }
  function spark(x:number,y:number,r:number,color:string){
    const g=c.createRadialGradient(x,y,0,x,y,r)
    g.addColorStop(0,color);g.addColorStop(1,color+'00')
    circle(x,y,r,g)
  }
  for(let i=0;i<800;i++){
    const x=rand()*2048,y=rand()*536,s=rand()
    c.globalAlpha=s*(1-y/540)
    circle(x,y,s<.98?s*1.8:3.3,'#fff9e9')
    if(s>.98){spark(x,y,14,'#fffcdd'); c.fillRect(x-9,y-.8,18,1);c.fillRect(x-.6,y-9,1,18)}
  }
  c.globalAlpha=1
  const px=[1512,695,1430][phase],py=[428,418,434][phase]
  const radius=[163,161,194][phase]
  spark(px,py,520,rim)
  function ring(front:boolean){
    c.save();c.translate(px,py);c.rotate(phase===1?.38:-.31)
    for(const [size,width,a] of [[2.26,2,.54],[2.44,6,.6],[2.57,16,.58],[2.8,3,.73],[3.05,1.5,.46]]){
      c.globalAlpha=a;c.strokeStyle=cloud;c.lineWidth=width
      c.beginPath();c.ellipse(0,0,radius*size,radius*size*.119,0,front?0:Math.PI,front?Math.PI:Math.PI*2)
      c.stroke()
    }
    c.restore()
  }
  ring(false)
  c.save();c.translate(px,py);c.rotate(phase===1?.38:-.31)
  const gas=c.createRadialGradient(-135,140,15,-34,37,radius*1.3)
  gas.addColorStop(0,sun);gas.addColorStop(.55,planet);gas.addColorStop(1,shade)
  circle(0,0,radius,gas);c.clip()
  for(let i=0;i<110;i++){
    c.globalAlpha=rand()*.105
    const y=rand()*radius*2-radius
    c.beginPath();c.moveTo(-radius,y-19);c.quadraticCurveTo(0,y+32,radius,y-19)
    c.strokeStyle=rand()<.48?shade:cloud;c.lineWidth=rand()**3*30+.75;c.stroke()
  }
  c.restore();ring(true)
  c.strokeStyle=sun;c.lineWidth=3
  c.beginPath();c.arc(px,py,radius,1.4,4.1);c.stroke()
  circle(px-314,py-87,34,shade)
  circle(px-307,py-91,29,mid)
  c.globalAlpha=.7
  spark(1040,601,425,sun)
  c.globalAlpha=1
  circle(1040,618,98,'#fff6cc')
  for(let i=0;i<75;i++){
    const x=rand()*2200-175,y=rand()**.52*427+220
    const w=rand()*365+23, h=rand()*18+3
    c.globalAlpha=rand()*.38+.09
    c.fillStyle=rand()<.83?cloud:low
    c.beginPath();c.moveTo(x,y);c.lineTo(x+w*.23,y-h*.31);c.lineTo(x+w*.39,y-h*.32);c.lineTo(x+w*.41,y-h*.6)
    c.lineTo(x+w*.57,y-h);c.lineTo(x+w*.66,y-h*.8);c.lineTo(x+w*.71,y-h*.26);c.lineTo(x+w,y);c.fill()
  }
  for(let i=0;i<8;i++){
    const x=rand()*2048,y=rand()*400
    c.globalAlpha=.38;c.beginPath();c.moveTo(x,y);c.lineTo(x+213,y-100);c.lineTo(x+2,y+2);c.fillStyle=cloud;c.fill()
  }
  for(let i=0;i<3;i++){
    c.globalAlpha=.27+i*.16;c.fillStyle=i===2?haze[phase]:shade
    c.beginPath();c.moveTo(0,1280)
    for(let x=0;x<2100;x+=rand()*55+7){
      const y=614+Math.sin(x/100+i)*33+rand()*46+i*39
      c.lineTo(x,y)
      if(rand()>.76){c.lineTo(x+15,y-53);c.lineTo(x+44,y-59);c.lineTo(x+47,y-43)}
    }
    c.lineTo(2080,1280);c.fill()
  }
  c.globalAlpha=1
  const fog=c.createLinearGradient(0,605,0,796)
  fog.addColorStop(0,haze[phase]+'00');fog.addColorStop(1,haze[phase])
  c.fillStyle=fog;c.fillRect(0,560,2048,720)
  return texture(c)
}

export function backdrop(camera:T.PerspectiveCamera){
  const maps=[0,1,2].map(panorama)
  const layers=maps.map((map,i)=>{
    const plane=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map,depthTest:false,depthWrite:false,transparent:true,fog:false}))
    plane.renderOrder=-100+i;camera.add(plane)
    return plane
  })
  // Render the background before opaque scenery by writing to the far plane.
  layers[0].material.transparent=false
  layers[0].material.depthTest=true
  layers[0].material.depthWrite=true
  for(let i=1;i<3;i++)layers[i].material.depthTest=true
  return (a:number,b:number,amount:number,yaw:number,pitch:number)=>{
    const h=2*Math.tan(camera.fov*Math.PI/360)*460
    layers.forEach((plane,i)=>{
      plane.visible=i===0||(i===b&&a!==b)
      if(!i)plane.material.map=maps[a]
      plane.material.opacity=i===0?1:amount
      plane.scale.set(h*1.35*1.6,h*1.35,1)
      plane.position.set(yaw*h*.29,h*(Math.tan(pitch)*.58),-460)
    })
  }
}
