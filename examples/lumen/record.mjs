import { bundleGame } from '../../tools/three/native/game-bundle.mjs';
import { resolve } from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';

const [dir, schedule] = process.argv.slice(2);
if (!dir || !schedule) throw Error('Usage: node examples/lumen/record.mjs DIR 0:3,1:1,2:4');
const rate = schedule === 'act1' ? 120 : 60;
// Sample exactly eight seconds per act. A fractional step gives the fast
// tunnel two shutter samples per video frame without clock drift.
const frames = schedule.startsWith('act')
  ? Array.from({ length: 8 * rate }, (_, i) => [Number(schedule.slice(3)), i / rate])
  : schedule.split(',').map((pair) => pair.split(':').map(Number));
if (frames.some(([index, t]) => ![0, 1, 2].includes(index) || !Number.isFinite(t) || t < 0))
  throw Error('Expected chapter 0, 1 or 2 and a non-negative time in seconds');
await mkdir(dir, { recursive: true });
const entry = resolve(dir, 'capture.js');
await writeFile(
  entry,
  `
import { TideRenderer } from '@tide3d/three';
import { createReel } from ${JSON.stringify(resolve('examples/lumen/reel.js'))};
const frames=${JSON.stringify(frames)};
const renderer=new TideRenderer();
renderer.setSize(innerWidth,innerHeight,false);
const draw=createReel(renderer);
let i=0;
renderer.setAnimationLoop(()=>{
  const frame=frames[i];
  draw(...frame);
  globalThis.__tideReplayProbe={capture:'f'+i,done:++i===frames.length,frame};
});
`,
);
const { bundle } = await bundleGame(entry);
await writeFile(resolve(dir, 'bundle.js'), bundle);
