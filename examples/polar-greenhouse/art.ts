import * as THREE from '@tide3d/three'

export const tau=2*Math.PI
export const iron=0x233952, navy=0x12253d, silver=0x94b4ca, snow=0xe2f2ff
export const orange=0xfb632a, gold=0xffbc39, cyan=0x33d7d9
export type Parent=THREE.Object3D
export type Paint=number | THREE.Material
const paints=new Map<number,THREE.MeshLambertMaterial>()
export function paint(tint:Paint) {
  if(typeof tint!=='number') return tint
  if(!paints.has(tint)) paints.set(tint,new THREE.MeshLambertMaterial({color:tint}))
  return paints.get(tint)!
}
export function luminous(tint:number,level=1) {
  return new THREE.MeshBasicMaterial({color:new THREE.Color(tint).multiplyScalar(level)})
}
export const cream=luminous(0xffc65c,2.8), ice=luminous(0x5aebff,2.2)
export const red=luminous(0xff4937,2.8)
export function place<T extends Parent>(p:Parent,obj:T,x:number,y:number,z:number) {
  obj.position.set(x,y,z)
  p.add(obj)
  return obj
}
export function group(p:Parent,x=0,y=0,z=0) {
  return place(p,new THREE.Group(),x,y,z)
}
export function shape(p:Parent,g:THREE.BufferGeometry,c:Paint,x:number,y:number,z:number,w=1,h=1,d=1) {
  const o=place(p,new THREE.Mesh(g,paint(c)),x,y,z)
  o.scale.set(w,h,d)
  o.castShadow=!o.material.transparent && !(o.material instanceof THREE.MeshBasicMaterial)
  o.receiveShadow=o.castShadow
  return o
}
export const cube=new THREE.BoxGeometry(), barrel=new THREE.CylinderGeometry(1,1,1,16)
export const cone=new THREE.ConeGeometry(1,1,9), crystal=new THREE.IcosahedronGeometry(1)
export const sphere=new THREE.SphereGeometry(1,14,10)
export function box(p:Parent,c:Paint,x:number,y:number,z:number,w:number,h:number,d:number) {
  return shape(p,cube,c,x,y,z,w,h,d)
}
export function drum(p:Parent,c:Paint,x:number,y:number,z:number,r:number,h:number) {
  return shape(p,barrel,c,x,y,z,r,h,r)
}
export function ball(p:Parent,c:Paint,x:number,y:number,z:number,w:number,h=w,d=w) {
  return shape(p,sphere,c,x,y,z,w,h,d)
}
export function lamp(p:Parent,color:number,x:number,y:number,z:number,intensity:number,range:number) {
  return place(p,new THREE.PointLight(color,intensity,range),x,y,z)
}
export function beam(p:Parent,c:Paint,a:number[],b:number[],size:number) {
  const v=new THREE.Vector3(b[0]-a[0],b[1]-a[1],b[2]-a[2])
  const m=box(p,c,(a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2,size,v.length(),size)
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize())
  return m
}
export function rng(seed:number) {
  return ()=>{
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return seed/4294967296
  }
}

// Collapse decorative meshes once. Animated assemblies stay ordinary scene nodes.
export function batch(root:THREE.Group) {
  root.updateMatrixWorld(true)
  const inverse=root.matrixWorld.clone().invert()
  const batches=new Map<string,THREE.Mesh[]>()
  root.traverse(child=>{
    if(!(child instanceof THREE.Mesh)) return
    const key=child.geometry.uuid+'-'+child.material.uuid
    if(!batches.has(key)) batches.set(key,[])
    batches.get(key)!.push(child)
  })
  root.clear()
  for(const list of batches.values()) {
    const m=new THREE.InstancedMesh(list[0].geometry,list[0].material,list.length)
    for(let i=0;i<list.length;i++) {
      m.setMatrixAt(i,new THREE.Matrix4().multiplyMatrices(inverse,list[i].matrixWorld))
    }
    m.castShadow=list[0].castShadow
    m.receiveShadow=list[0].receiveShadow
    m.frustumCulled=false
    root.add(m)
  }
}

export function shadow(p:Parent,x:number,z:number,r:number) {
  const m=new THREE.MeshBasicMaterial({color:0x091938,depthWrite:false,transparent:true,opacity:.25})
  const s=shape(p,new THREE.CircleGeometry(1,24),m,x,.022,z,r,r*.8,1)
  s.rotation.x=-Math.PI/2
  return s
}
