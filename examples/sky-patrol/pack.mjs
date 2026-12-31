// Make an offline HTML for WebGPU browsers from the same TS entry used by cargo tide.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { bundleGame } from '../../tools/three/native/game-bundle.mjs';
const dir = 'examples/sky-patrol';
const root = 'target/sky-patrol';
await mkdir(root, { recursive: true });

const encode = (data) => gzipSync(data, { level: 9 }).toString('base64');
const backend = await readFile('target/tide3d-three/backend.js', 'utf8');
const wasm = await readFile('target/tide3d-three/backend_bg.wasm');
const { bundle, license } = await bundleGame(dir + '/main.ts');
const page = `<!doctype html><html lang="zh-CN"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>南港夜航 · Tide3D</title>
<style>body{margin:0;display:grid;place-items:center;height:100dvh;background:#070f1b;color:#b5fff3;font:16px system-ui;overflow:hidden}canvas{display:block;touch-action:none}#boot{position:absolute;max-width:80vw}</style>
<body><div id="boot">南港夜航　·　正在进入港区</div><!--TIDE--></body></html>`;
const app = `<script type="module">
${backend}
async function inflate(b64) {
 const bytes=Uint8Array.from(atob(b64),x=>x.charCodeAt(0));
 return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
try{
 if(!navigator.gpu) throw Error('请使用支持 WebGPU 的新版 Chrome 或 Edge 打开');
 await __wbg_init({module_or_path:await inflate('${encode(wasm)}')});
 globalThis.__tideHost={init(){},connect,decodeSample,createSimulation:()=>new Simulation()};
 const entry=URL.createObjectURL(new Blob([await inflate('${encode(bundle)}')],{type:'text/javascript'}));
 try {await import(entry);document.getElementById('boot').hidden=true;} finally { URL.revokeObjectURL(entry) }
} catch(error) {document.getElementById('boot').textContent=String(error);throw error}
</script>`;
const credits =
  'South Harbor Night Patrol. Game by OpenBitFun / DeepSeek Flash using Tide3D Harbor Kit.';
await writeFile(
  root + '/南港夜航.html',
  page.replace('<!--TIDE-->', () => app + '\n<!--\n' + license + '\n' + credits + '\n-->'),
);
