// Build a portable offline exhibition. No server, browser extension or CDN.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const { build } = createRequire(resolve('tools/three/native/package.json'))('esbuild');
const dir = resolve(process.argv[2] || 'target/lumen');
const stills = process.argv[3];
const audio = process.argv[4];
const sdk = resolve('target/tide3d-three');
const entry = resolve('examples/lumen');
const compiled = await build({
  entryPoints: [entry + '/web.js'],
  alias: { '@tide3d/three': sdk + '/index.js', 'lumen-backend': sdk + '/backend.js' },
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  bundle: true,
  write: false,
  minify: true,
});
let markup = await readFile(entry + '/index.html', 'utf8');
const assets = { stills: [], audio: null };
if (stills) {
  for (const index of [0, 1, 2]) {
    assets.stills.push(
      'data:image/jpeg;base64,' +
        (await readFile(resolve(stills, 'thumb' + index + '.jpg'))).toString('base64'),
    );
  }
}
if (audio) assets.audio = 'data:audio/mp4;base64,' + (await readFile(audio)).toString('base64');
const license = await readFile(sdk + '/THREE-LICENSE.txt', 'utf8');
const wasm = (await readFile(sdk + '/backend_bg.wasm')).toString('base64');
const script =
  'const exhibition=' +
  JSON.stringify(assets) +
  ';const runtime="' +
  wasm +
  '";\n' +
  compiled.outputFiles[0].text;
markup = markup.replace(
  '<!--entry-->',
  () =>
    `<!--${license}-->\n<script type="module">${script.replace(/<\/script/gi, '<\\/script')}</script>`,
);
await mkdir(dir, { recursive: true });
await writeFile(resolve(dir, 'LUMEN.html'), markup);
