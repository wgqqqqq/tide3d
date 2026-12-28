// A portable file for a WebGPU-capable browser. No web server or CDN.
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const html = await readFile('target/web/relay.html', 'utf8');
const script = await readFile('target/web/tide3d.js');
const wasm = await readFile('target/web/tide3d_bg.wasm');
const packed = html
  .replace("'./tide3d.js'", () => "'data:text/javascript;base64," + script.toString('base64') + "'")
  .replace(
    'await init();',
    () =>
      "await init({module_or_path:Uint8Array.from(atob('" +
      wasm.toString('base64') +
      "'),c=>c.charCodeAt(0))});",
  );
assert(!packed.includes('./tide3d.js') && packed.includes('module_or_path:'));
await writeFile('target/relay.html', packed);
