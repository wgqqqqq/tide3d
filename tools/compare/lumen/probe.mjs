// Exploratory ablation only. Never mix these altered shots into the parity table.
import { writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { bundleGame } from '../../three/native/game-bundle.mjs';
import { child } from './hosts.mjs';
import { percentile } from './stats.mjs';
const root = resolve(process.argv[2] || 'target/lumen-perf');
const entry = join(root, 'probe.js');
const cases = [
  'control',
  'no-dispersion',
  'no-transmission',
  'no-beads',
  'no-knot',
  'no-film',
  'no-environment',
  'unlit',
  'no-background',
  'background-only',
  'control-again',
];
const warm = 10,
  count = 28;
const source = `
  import {nacre} from ${JSON.stringify(resolve('examples/lumen/nacre.js'))};
  import {TideRenderer,MeshBasicMaterial,ACESFilmicToneMapping} from '@tide3d/three';
  const renderer=new TideRenderer();
  renderer.setSize(innerWidth,innerHeight,false);
  renderer.toneMapping=ACESFilmicToneMapping;
  const draw=nacre();
  const modes=${JSON.stringify(cases)};
  let tick=0;
  const originals=new Map();
  const flat=new MeshBasicMaterial({color:0x81bada});
  let lighting,background;
  const adapter={
   getDrawingBufferSize:v=>renderer.getDrawingBufferSize(v),
   render(scene,camera){
     if(tick%${warm + count}===0){
       const mode=modes[Math.floor(tick/${warm + count})];
       lighting??=scene.environment;
       background??=scene.background;
       scene.background=mode==='no-background'?null:background;
       scene.environment=mode==='no-environment'?null:lighting;
       for(const obj of scene.children){
         if(!obj.isMesh)continue;
         if(!originals.has(obj)) originals.set(obj,obj.material.clone());
         const mat=originals.get(obj).clone();
         if(mode==='no-film')mat.iridescence=0;
         if(mode==='no-transmission')mat.transmission=0;
         if(mode==='no-dispersion')mat.dispersion=0;
         obj.visible=mode!=='background-only'&&!(obj.isInstancedMesh?mode==='no-beads':mode==='no-knot');
         obj.material=mode==='unlit'?flat:mat;
       }
     }
     renderer.render(scene,camera);
   }
  };
  renderer.setAnimationLoop(()=>{draw(adapter,3.12,0,0);tick++});
`;
writeFileSync(entry, source);
const { bundle } = await bundleGame(entry);
const file = join(root, 'probe-bundle.js');
writeFileSync(file, bundle);
const probe = child(resolve(process.argv[3] || 'target/release/examples/offscreen-throughput'), [
  file,
  '1920',
  '1080',
  join(root, 'probe.rgba'),
]);
try {
  const info = JSON.parse(await probe.receive());
  const runs = [];
  for (const mode of cases) {
    await probe.send(JSON.stringify([warm, 1, 0]));
    const row = await probe.send(JSON.stringify([count, 1, 0]));
    const median = percentile(
      row.groups.map((n, i) => n - (row.groups[i - 1] || 0)),
      0.5,
    );
    runs.push({ mode, median, ...row });
    console.log(mode, median.toFixed(2));
  }
  writeFileSync(join(root, 'probe.json'), JSON.stringify({ info, warm, count, runs }, null, 2));
} finally {
  probe.close();
}
