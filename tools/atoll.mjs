// After cargo tide build web, bundle the game, WebGPU bindings and WASM as
// one file that can also be opened directly in a WebGPU-capable browser.
import { readFile, writeFile } from 'node:fs/promises';

const dir = 'target/web/';
const scene = process.argv.includes('--aurora') ? 'aurora' : 'atoll';
const [html, module, wasm] = await Promise.all([
  readFile(dir + 'expedition.html', 'utf8'),
  readFile(dir + 'tide3d.js', 'base64'),
  readFile(dir + 'tide3d_bg.wasm', 'base64'),
]);
const game = html
  .replace("new URLSearchParams(location.search).has('" + scene + "')", 'true')
  .replace(/ if\(location\.protocol===[^\n]+\n/, '')
  .replace("'./tide3d.js'", "'data:text/javascript;base64," + module + "'")
  .replace('await init();', "await init({module_or_path:Uint8Array.from(atob('" +
    wasm + "'),ch=>ch.charCodeAt(0))});");
if (game.includes("location.protocol===") || !game.includes('const ' + scene + ' = true;') ||
    !game.includes('data:text/javascript;base64,') || !game.includes('module_or_path:Uint8Array'))
  throw new Error('The game entry point has changed. Check the offline packager.');
await writeFile(dir + scene + '.html', game);
console.log('Ready in target/web/' + scene + '.html');
