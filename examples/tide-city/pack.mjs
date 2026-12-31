// Make an offline HTML for WebGPU browsers from the same TS entry used by cargo tide.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { bundleGame } from '../../tools/three/native/game-bundle.mjs';
const dir = 'examples/tide-city';
const root = 'target/tide-city';
await mkdir(root, { recursive: true });

const encode = (data) => gzipSync(data, { level: 9 }).toString('base64');
const backend = await readFile('target/tide3d-three/backend.js', 'utf8');
const wasm = await readFile('target/tide3d-three/backend_bg.wasm');
for (const [source, filename] of [
  [dir, '潮汐之城'],
  ['examples/harbor-kit', '港城资产展厅'],
]) {
  const { bundle, license } = await bundleGame(source + '/main.ts');
  const dash = await readFile(source + '/dashboard.js', 'utf8');
  const page = (await readFile(source + '/shell.html', 'utf8')).replace(
    '<!--SHELL-->',
    () => '<script type="module">' + dash + '</script>',
  );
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
 try {await import(entry)} finally { URL.revokeObjectURL(entry) }
} catch(error) {document.getElementById('boot').textContent=String(error);throw error}
</script>`;
  const credits = await readFile(dir + '/CREDITS.md', 'utf8');
  await writeFile(
    root + '/' + filename + '.html',
    page.replace('<!--TIDE-->', () => app + '\n<!--\n' + license + '\n' + credits + '\n-->'),
  );
}
