// Unit test the native application host without a GPU. Pixel compositing is
// tested separately in packages/native-js/src/canvas.rs using real QuickJS.
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { Storage } from './document.js';

const values = new Map();
const disk = {
  getItem: (key) => values.get(key),
  setItem: (key, value) => values.set(key, value),
};
const storage = new Storage(disk);
storage.setItem('../slot', 0);
storage.setItem('名字', '旅人');
assert.deepEqual([...values.keys()], ['document.v1']);
const reopened = new Storage(disk);
assert.equal(reopened.getItem('../slot'), '0');
assert.equal(reopened.key(1), '名字');
assert.equal(reopened.key(2), null);
reopened.removeItem('../slot');
assert.equal(new Storage(disk).getItem('../slot'), null);
const full = new Storage({
  ...disk,
  setItem() {
    throw Error('quota');
  },
});
assert.throws(() => full.clear(), /quota/);
assert.equal(full.getItem('名字'), '旅人');
reopened.clear();
assert.equal(new Storage(disk).length, 0);

const draws = [];
const root = vm.createContext({
  __native: {
    addFont: () => true,
    decode: (data) => ({ width: 1, height: 1, data }),
    canvas: () => ({
      id: 42,
      read: () => new Uint8Array([1, 2, 3, 4]),
      draw: (s) => draws.push(JSON.parse(s)),
      solid: (p, style) => draws.push({ matrix: [...p], style }),
      blit: (id, s) => draws.push({ id, ...JSON.parse(s) }),
    }),
  },
  innerWidth: 640,
  innerHeight: 400,
});
const script = await build({
  stdin: {
    contents: `import {installDocument} from './document.js';
  Date.now=()=>globalThis.now;
  globalThis.now=100;
  installDocument('<html><body><section id="root"><canvas width="99" id="board"></canvas></section></body></html>', [], '', true);`,
    resolveDir: import.meta.dirname,
  },
  write: false,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
});
vm.runInContext(
  await readFile(new URL('../../../packages/native-js/src/host.js', import.meta.url), 'utf8'),
  root,
);
vm.runInContext(script.outputFiles[0].text, root);
const { document } = root;
root.now += 4500;
assert.equal(root.performance.now(), 4500);
let first;
root.requestAnimationFrame((now) => (first = now));
root.__step(0);
assert.equal(first, 4500);
// Wall-clock time after startup does not affect fixed-step playback.
root.now += 100000;
assert.equal(root.performance.now(), 4500);
const svg = new root.DOMParser().parseFromString(
  '<svg><path d="M0 0L1 1"/></svg>',
  'image/svg+xml',
);
assert.equal(svg.querySelector('path').style.fill, '');
document
  .getElementById('root')
  .insertAdjacentHTML('beforeend', '<button data-action="open"><b>Go</b></button>');
const button = document.querySelector('[data-action=open]');
assert.equal(button.querySelector('b').textContent, 'Go');
assert.equal(button.style.fill, '');
button.style.setProperty('--text', '#888');
assert.equal(button.style.getPropertyValue('--text'), '#888');
button.classList.toggle('active', true);
assert.equal(document.querySelector('button.active'), button);
let pressed;
root.addEventListener('keydown', (e) => (pressed = e.code));
root.__keyboard('Enter', true);
assert.equal(pressed, 'Enter');
const edges = [];
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'blur'])
  root.addEventListener(type, (e) => edges.push([type, e.clientX, e.clientY]));
root.__pointerButton(16, 24, true);
root.__pointer(16, 25);
root.__pointerButton(17, 25, false);
root.__pointerCancel(21, 27);
root.__blur();
assert.deepEqual(edges, [
  ['pointerdown', 16, 24],
  ['pointermove', 16, 25],
  ['pointerup', 17, 25],
  ['pointercancel', 21, 27],
  ['blur', undefined, undefined],
]);
const canvas = document.getElementById('board');
assert.equal(canvas.width, 99);
assert.equal(canvas.getContext('2d'), canvas.getContext('2d'));
const ctx = canvas.getContext('2d');
ctx.save();
ctx.translate(2, 3);
ctx.fillStyle = '#0f0';
ctx.fillRect(3, 4, -2, 1);
ctx.restore();
ctx.drawImage(document.createElement('canvas'), 0, 0);
ctx.beginPath();
ctx.arc(1, 1, 1, 0, 2 * Math.PI);
ctx.fill();
assert.deepEqual(draws[0], { style: '#0f0', matrix: [1, 0, 0, 1, 2, 3, 1, 4, 2, 1, 1, 0] });
assert.equal(draws[1].id, 42);
assert.equal(draws[2].style, '#000');
assert.equal(draws[2].d.match(/A/g).length, 2);
ctx.font = 'italic bold 22px/1.4 "Arial", sans-serif';
ctx.fillText('AV', 4, 8);
ctx.measureText('AV');
for (const draw of draws.slice(3, 5)) {
  assert.equal(draw.text[3], 22);
  assert.deepEqual(draw.text.slice(7), ['arial', 700]);
}
ctx.font = '400 14px Arial';
ctx.strokeText('AV', 4, 8);
assert.deepEqual(draws[5].text.slice(7), ['arial', 400]);
// Native uploads must observe application writes to a retrieved snapshot.
// Drawing again invalidates that snapshot. Zero is also a valid surface ID.
const source = root.__tideHost.canvasSource;
assert.equal(source(canvas), 42);
assert.equal(source(button), null);
assert.equal(ctx.cache, null);
canvas.data[2] = 155;
assert.equal(source(canvas), null);
assert.equal(canvas.data[2], 155);
ctx.fillRect(0, 0, 1, 1);
ctx.surface.id = 0;
assert.equal(source(canvas), 0);
Object.defineProperty(canvas, 'data', { value: new Uint8Array(4) });
assert.equal(source(canvas), null);
const image = document.createElementNS('http://www.w3.org/1999/xhtml', 'img');
let loaded = false;
root.__tideAssets = { test: new Uint8Array([255, 127, 0, 255]) };
image.addEventListener('load', () => (loaded = true));
image.src = 'test';
await Promise.resolve();
assert(loaded && image.complete);
assert.equal(root.__tideHost.imageSource(image), null);
let reads = 0;
const uploads = [];
root.__native.prepareWebP = (bytes) =>
  bytes[0] === 255
    ? {
        width: 1,
        height: 1,
        pixels() {
          reads++;
          return bytes.slice();
        },
        upload: (...args) => uploads.push(args),
      }
    : null;
image.src = 'test';
const host = root.__tideHost;
const nativeImage = host.imageSource(image);
assert(nativeImage);
image.width = 2;
assert.equal(host.imageSource(image), null);
image.width = 1;
// The GPU lease supplies the direct image binding. A headless host omits it.
root.__native.render = () => true;
root.__native.renderer_available = () => true;
host.connect().uploadImage(7, [], [], 1, 1, nativeImage, 99, 3);
assert.deepEqual(uploads, [[7, [], [], 1, 1, 99, 3]]);
assert.equal(reads, 0);
image.data[1] = 5;
assert.equal(image.data[1], 5);
assert.equal(reads, 1);
assert.equal(host.imageSource(image), null);
image.src = 'test';
assert(host.imageSource(image));
image.data = new Uint8Array(4);
assert.equal(host.imageSource(image), null);
assert.equal(reads, 1);
image.src = 'test';
root.__tideAssets.other = new Uint8Array([0, 255, 0, 255]);
image.src = 'other';
assert.equal(host.imageSource(image), null);
assert.equal(image.data[1], 255);
const animation = button.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80 });
root.__step(40);
assert.equal(button.style.opacity, '0.5');
root.__step(81);
assert.equal(animation.playState, 'finished');
let fired = false;
const id = root.setTimeout(() => (fired = true), 0);
root.clearTimeout(id);
await Promise.resolve();
assert.equal(fired, false);
// The optional document clock can have work even with no RAF callbacks.
root.setTimeout(() => (fired = true), 5);
assert.equal(root.__framePending, true);
root.__step(86);
assert.equal(fired, true);
root.localStorage.setItem('x', 7);
assert.equal(root.localStorage.getItem('x'), '7');
console.log('Native document probe passed');
