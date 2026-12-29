import * as T from '@tide3d/three'
export type P=[number,number,number]
const ink=new Map<number,T.Color>()
function rgb(n:number){
  let c=ink.get(n)
  if(!c){ c=new T.Color(n); ink.set(n,c) }
  return c
}
// One draw per painted object. The normals are implicit in the hand-painted facets.
export class Paint {
  points:number[]=[]
  shades:number[]=[]
  constructor(private transform?:(p:P)=>P){}
  vertex(p:P,c:number){
    const [x,y,z]=this.transform?this.transform(p):p, k=rgb(c)
    this.points.push(x,y,z); this.shades.push(k.r,k.g,k.b)
  }
  tri(a:P,b:P,c:P,i:number,j=i,k=i) {
    this.vertex(a,i); this.vertex(b,j); this.vertex(c,k)
  }
  quad(a:P,b:P,c:P,d:P,i:number,j=i,k=i,l=i){
    this.tri(a,b,c,i,j,k); this.tri(a,c,d,i,k,l)
  }
  box(x:number,y:number,z:number,w:number,h:number,d:number,top:number,face=top,side=face){
    const l=x-w/2,r=x+w/2,t=y+h/2,b=y-h/2,f=z+d/2,n=z-d/2
    this.quad([l,t,f],[r,t,f],[r,t,n],[l,t,n],top)
    this.quad([l,t,f],[r,t,f],[r,b,f],[l,b,f],face)
    this.quad([l,t,n],[r,t,n],[r,b,n],[l,b,n],face)
    for(const a of [l,r]) this.quad([a,t,f],[a,t,n],[a,b,n],[a,b,f],side)
    this.quad([l,b,f],[r,b,f],[r,b,n],[l,b,n],side)
  }
  ring(x:number,y:number,z:number,outer:number,inner:number,c:number,n=48,start=0,end=2*Math.PI){
    function point(i:number,r:number):P{
      const a=start+(end-start)*i/n
      return [x+r*Math.cos(a),y+r*Math.sin(a),z]
    }
    for(let i=0;i<n;i++) this.quad(point(i,inner),point(i,outer),point(i+1,outer),point(i+1,inner),c)
  }
  mesh(fog=true){
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(this.points,3))
    g.setAttribute('color',new T.Float32BufferAttribute(this.shades,3))
    g.computeBoundingSphere()
    return new T.Mesh(g,new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,fog}))
  }
}
export const mint=0x67ffeb, gold=0xffca38, cream=0xfff6d8, dark=0x10132b, red=0xff3a28
export const pi=Math.PI
export function rng(seed:number){return ()=>((seed=seed*16807%2147483647)/2147483647)}
