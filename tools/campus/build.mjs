// Build three renderer variants from a single entry list and snapshot the
// complete TypeScript input set (the host manifest hashes each entry only).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const root = resolve(process.env.TIDE_JS_OUT || 'target/campus');
const src = fileURLToPath(new URL('.', import.meta.url));
const three = resolve(process.env.THREE_DIR || '../three.js');
const sha = (data) => createHash('sha256').update(data).digest('hex');
const sources = {};
for (const file of (await readdir(src)).filter((f) => f.endsWith('.ts')).sort()) {
  const data = await readFile(join(src, file), 'utf8');
  sources[file] = { hash: sha(data), lines: data.trimEnd().split('\n').length };
}
const entries = ['avenue', 'rain', 'aerial'].map((n) => join(src, n + '.ts'));
execFileSync(process.execPath, ['tools/three/native/bundle.mjs', ...entries], {
  stdio: 'inherit',
  env: { ...process.env, TIDE_JS_OUT: root },
});
const tide = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const source = { sources, hash: sha(JSON.stringify(sources)) };
await writeFile(
  join(root, 'source.json'),
  JSON.stringify({ ...source, tide: tide.cases }, null, 2),
);
const git = (f) =>
  execFileSync('git', ['-C', three, 'show', tide.revision + ':' + f], { maxBuffer: 4 << 20 });
for (const version of ['r180', 'r188']) {
  const dir = join(root, version);
  await mkdir(dir, { recursive: true });
  for (const file of ['three.module.js', 'three.core.js', 'LICENSE']) {
    const path = file === 'LICENSE' ? file : 'build/' + file;
    if (version === 'r188') await writeFile(join(dir, file), git(path));
    else await copyFile(join(src, 'node_modules/three', path), join(dir, file));
  }
  const cases = [];
  for (const { name, sourceHash, lines } of tide.cases) {
    assert.equal(sourceHash, sources[name + '.ts'].hash);
    const result = await build({
      entryPoints: [join(src, name + '.ts')],
      alias: { three: join(dir, 'three.module.js') },
      platform: 'neutral',
      target: 'es2022',
      bundle: true,
      format: 'iife',
      minify: true,
      write: false,
    });
    const js = result.outputFiles[0].contents;
    await writeFile(join(dir, name + '.js'), js);
    cases.push({ name, sourceHash, lines, sha256: sha(js) });
  }
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({ ...tide, revision: version, source, cases }, null, 2),
  );
  await writeFile(
    join(dir, 'index.html'),
    `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;overflow:hidden}</style><body><script>
 const name=new URLSearchParams(location.search).get('scene')||'avenue'
 if(!${JSON.stringify(cases.map((c) => c.name))}.includes(name))throw Error('Unknown scene')
 const script=document.createElement('script')
 script.onload=()=>{
    const {renderer,population,buildings,instances}=window.campus
    window.__reference=renderer
    window.__sceneStats=()=>({population,buildings,staticInstances:instances})
 }
 script.src=name+'.js'
 document.body.appendChild(script)
</script>`,
  );
}
