import * as T from '@tide3d/three';
import { streamCells } from '@tide3d/engine';

const towerShader = (clock: { value: number }) =>
  new T.ShaderMaterial({
    uniforms: { uTime: clock },
    defines: { DECKS: 1 },
    vertexShader: `
 attribute vec4 aTower;
 uniform float uTime;
 varying vec4 vTower;
 varying vec3 vNorm;
 varying vec3 vWorld;
 varying vec2 vPanel;
 varying vec2 vCoord;
 void main(){
   vTower=aTower;
   vec3 p=position;
   // The mast flexes at its tip. The projecting observation decks orbit
   // slowly without disturbing the straight rows of columns below them.
   float yaw=sin(uTime*.3+aTower.w*200.)*smoothstep(.91,.965,p.y)*.65;
   p.xz=vec2(p.x*cos(yaw)+p.z*sin(yaw),p.z*cos(yaw)-p.x*sin(yaw));
   p.xz*=mix(1.,1.-smoothstep(.41,.78,p.y)*.65,step(.51,aTower.w));
   p.x+=smoothstep(.91,1.,p.y)*sin(1.7*uTime+aTower.w*20.)*.065;
   vNorm=normalize(vec3(normal.x*cos(yaw)+normal.z*sin(yaw),normal.y,normal.z*cos(yaw)-normal.x*sin(yaw)));
   vec4 worldPos=modelMatrix*instanceMatrix*vec4(p,1.);
   vWorld=worldPos.xyz;
   vCoord=vec2(uv.x,p.y);
   vPanel=vec2(uv.x*12.,p.y*aTower.y);
   gl_Position=projectionMatrix*viewMatrix*worldPos;
 }`,
    fragmentShader: `
 uniform float uTime;
 varying vec4 vTower;
 varying vec3 vNorm;
 varying vec3 vWorld;
 varying vec2 vPanel;
 varying vec2 vCoord;
 float hashCell(vec2 p){
    vec3 c=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
    c+=dot(c,c.yzx+33.33);
    return fract((c.x+c.y)*c.z);
 }
 float trim(float d,float w,float aa){
   return 1.-smoothstep(w,w+aa,abs(d));
 }
 void main(){
   vec3 n=normalize(vNorm);
   vec3 eye=cameraPosition-vWorld;
   vec3 viewDir=normalize(eye);
   float dist=length(eye);
   float id=vTower.w;
   vec2 c=fract(vPanel);
   float h=vCoord.y;
   float sun=clamp(dot(n,normalize(vec3(-.323,.096,-1.))),0.,1.);
   float glint=pow(max(dot(reflect(-viewDir,n),normalize(vec3(-.323,.096,-1.))),0.),11.);
   vec3 cyan=vec3(.06,1.55,2.15);
   vec3 neon=mix(cyan,vec3(2.4,.42,.075),step(.53,id));
   vec3 base=vec3(.019,.024,.079)+vec3(.036,.044,.029)*id;
   vec3 wall=base*(.52+c.x*.19+sun);
   float line=fwidth(h);
   float sw=fwidth(vPanel.x);
   float lightEdge=trim(c.x-.48,.034,sw);
   float rail=trim(c.x-.05,.044,sw);
   float deck=trim(h-.792,.004,line)+trim(h-.867,.002,line);
   float neonStrip=step(.79,hashCell(vec2(floor(vPanel.x),id*121.)))*lightEdge;
   vec2 grid=vPanel*vec2(ceil(vTower.x*1.6),1.47);
   float seed=hashCell(floor(grid)+id*127.+vTower.z);
   vec2 a=abs(fract(grid)-.5);
   vec2 fw=fwidth(grid);
   vec2 w=1.-smoothstep(vec2(.226,.204),vec2(.25,.266)+fw,a);
   float windows=w.x*w.y*step(.675,seed);
   float panel=step(.09,c.x)*step(c.x,.96)*step(.30,h)*step(h,.754);
   float horizon=pow(clamp(1.-abs(viewDir.y)*1.5,0.,1.),3.);
   wall+=glint*vec3(1.7,.59,.21)+sun*vec3(.18,.039,.048);
   wall+=panel*horizon*vec3(.024,.034,.089);
   wall+=rail*vec3(.044,.035,.057);
   wall+=neon*neonStrip*step(.29,h)*step(h,.732)*.54;
   wall+=panel*windows*mix(vec3(.79,.4,.16),vec3(.04,.57,.97),step(.92,seed))*(1.-smoothstep(.4,2.,fw.y));
   #if DECKS
    wall*=mix(1.,.37,step(.756,h));
    float blink=smoothstep(.75,.99,sin(uTime*3.+id*215.));
    wall+=neon*deck*.83;
    wall+=vec3(4.,.162,.049)*step(.985,h)*(.34+blink);
    wall+=vec3(.06,.5,.82)*step(.98,h)*step(id,.44);
    wall+=vec3(.56,.33,.36)*max(n.y,0.)*.56;
    wall+=vec3(.145,.046,.035)*max(-n.y,0.)*step(.75,h);
   #endif
   float depth=1.-exp(-max(0.,dist-21.)*.0065);
   float depthFog=smoothstep(95.,177.,dist);
   float f=max(depth*.84,depthFog);
   float warm=exp(-length(viewDir-normalize(vec3(.323,-.096,1.)))*2.4);
   vec3 haze=mix(vec3(.134,.112,.285),vec3(1.77,.36,.17),warm);
   float cloud=smoothstep(8.,38.,cameraPosition.y-vWorld.y);
   vec3 col=mix(wall,haze*.77,f);
   col=mix(col,haze*vec3(1.01,.96,1.),cloud*.86);
   gl_FragColor=vec4(col,1.);
 }`,
  });

// A fluted taper and projecting observation decks, followed by an antenna.
// Each pair gives normalized height and radius.
function tower() {
  const pairs = [
    [0, 0.89],
    [0.22, 1],
    [0.26, 0.8],
    [0.733, 0.7],
    [0.741, 0.78],
    [0.756, 0.79],
    [0.764, 0.69],
    [0.766, 0.46],
    [0.778, 0.46],
    [0.787, 0.97],
    [0.795, 0.98],
    [0.801, 0.83],
    [0.822, 0.7],
    [0.843, 0.56],
    [0.847, 0.55],
    [0.856, 0.24],
    [0.863, 0.29],
    [0.868, 0.43],
    [0.873, 0.41],
    [0.878, 0.16],
    [0.895, 0.14],
    [0.912, 0.039],
    [0.982, 0.023],
    [0.985, 0.046],
    [0.991, 0.047],
    [1, 0],
  ];
  const positions: number[] = [],
    normals: number[] = [],
    uv: number[] = [],
    triangles: number[] = [];
  for (let k = 1; k < pairs.length; k++) {
    const [h, r] = pairs[k - 1],
      [top, radius] = pairs[k];
    for (let side = 0; side < 12; side++) {
      const a = (side * Math.PI) / 6;
      const n = new T.Vector3(
        Math.sin(a + Math.PI / 12),
        (r - radius) / ((top - h) * 18),
        Math.cos(a + Math.PI / 12),
      ).normalize();
      const j = positions.length / 3;
      for (const [v, scale] of [
        [h, r],
        [top, radius],
      ]) {
        for (const theta of [a, a + Math.PI / 6]) {
          positions.push(scale * Math.sin(theta), v, scale * Math.cos(theta));
          normals.push(n.x, n.y, n.z);
          uv.push(theta / (Math.PI * 2), v);
        }
      }
      triangles.push(j, j + 1, j + 2, j + 1, j + 3, j + 2);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(triangles);
  return g;
}
export function habitats(scene: T.Scene, clock: { value: number }) {
  const material = towerShader(clock),
    form = tower();
  const matrix = new T.Matrix4();
  const size = 64;
  return streamCells(
    size,
    3,
    (ix, iz, seed) => {
      let s = seed;
      function rand() {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        return s / 4294967296;
      }
      const plots: number[][] = [];
      // Leave a clear air lane at x=0 and a sight line toward the setting star.
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 5; j++) {
          const x = (ix + (i + 0.16 + 0.68 * rand()) / 5) * size;
          const z = (iz + (j + 0.16 + 0.68 * rand()) / 5) * size;
          const radius = 1 + rand() * 4.0;
          const height = 40 + rand() ** 2 * 34 + (rand() > 0.895 ? 17 : 0);
          const id = rand();
          if (Math.abs(x) < radius + 9 || (Math.abs(x) < 25 && z > -28 && z < 16)) continue;
          plots.push([x, z, radius, height, id]);
        }
      if (ix === -1 && iz === -1) {
        plots.push([-13.7, -11, 4.45, 79, 0.279], [-21, -21, 3.7, 63, 0.82]);
      }
      if (ix === 0 && iz === -1) {
        plots.push([15, -14, 4.72, 72, 0.74], [22, -27, 2.96, 64, 0.24]);
      }
      // The static columns and indices can be shared. Only tower data is per cell.
      const g = new T.BufferGeometry();
      for (const name of ['position', 'uv', 'normal'])
        g.setAttribute(name, form.getAttribute(name));
      g.setIndex(form.index);
      const mesh = new T.InstancedMesh(g, material, plots.length);
      const attrs = new Float32Array(plots.length * 4);
      plots.forEach(([x, z, r, h, id], i) => {
        matrix.makeScale(r, h, r).setPosition(x, -46, z);
        mesh.setMatrixAt(i, matrix);
        attrs.set([r, h, (x + z) * 0.03, id], i * 4);
      });
      g.setAttribute('aTower', new T.InstancedBufferAttribute(attrs, 4));
      mesh.computeBoundingSphere();
      scene.add(mesh);
      return mesh;
    },
    (mesh) => {
      mesh.removeFromParent();
      mesh.dispose();
      mesh.geometry.dispose();
    },
    3761,
  );
}
