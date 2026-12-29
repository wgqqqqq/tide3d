// Public game entry, one injected observer, two independent host input paths.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const mode = process.argv[2] ?? 'all';
assert.ok(['all', 'macos', 'web'].includes(mode));
const entry = 'examples/reef-relay/main.ts';
const out = resolve('target/reef-check');
mkdirSync(out, { recursive: true });
const run = mkdtempSync(join(out, 'run-'));
console.log(run);
const observer = `
const checking = [];
for(const action of ['ping','interact']) game.input.on(action,()=>checking.push(action));
let checkpoint=0, lastTick=0, mountedFrame;
const restored = stage===2;
const stops = restored ? [
  ['restore',s=>s.stage===2 && !s.playing && !s.gate,'tap'],
  ['depart',s=>s.playing,'+ArrowRight'],
  ['east',s=>s.x>=4.65,'-ArrowRight','tap'],
  ['home',s=>s.stage===3,'+ArrowDown'],
  ['dock',s=>s.z>=2.5,'-ArrowDown','tap'],
  ['finish',s=>s.stage===4 && !s.playing,'tap'],
  ['restart',s=>s.stage===0 && !s.playing && s.gate],
] : [
  ['start',s=>s.stage===0 && !s.playing,'tap'],
  ['sail',s=>s.playing,'+ArrowRight'],
  ['west',s=>s.x>=-4.93,'-ArrowRight','tap'],
  ['north',s=>s.stage===1,'+ArrowUp'],
  ['gate',s=>s.z<=-3.05,'-ArrowUp','tap'],
  ['unlocked',s=>s.stage===2 && !s.gate]
];
globalThis.readRelay=()=>{
 if (game.tick-lastTick>480) throw Error('Timeout at '+stops[checkpoint][0]+' '+JSON.stringify([game.find('sub').position,game.input.held('right'),game.levels.gameplay().components]));
 if (game.tick-lastTick<10 || !game.renderer?.info.tide) return null;
 const pos=game.find('sub').position;
 const {overlayMeshes,gpuSkins,matrixScanned}=game.renderer.info.tide;
 const state={...game.levels.gameplay().components.dive,x:pos.x,z:pos.z,overlayMeshes,gpuSkins,matrixScanned};
 const [capture,match,...actions]=stops[checkpoint];
 if(!state.ready||!match(state))return null;
 // An async GLB may have mounted between draws. Observe a frame rendered
 // after the mount, then check its skin count independently below.
 if(capture==='start'||capture==='restore'||capture==='restart'){
  mountedFrame??=game.renderer.info.render.frame;
  if(game.renderer.info.render.frame===mountedFrame)return null;
  mountedFrame=undefined;
 }
 lastTick=game.tick;
 return {...state,capture,actions,presses:[...checking],done:++checkpoint===stops.length};
};
if(globalThis.__tideHost.native){
 const step=globalThis.__step;
 const directions={ArrowRight:[.35,.50],ArrowUp:[.2,.34],ArrowDown:[.2,.66]};
 let held;
 globalThis.__step=(ms)=>{
  if(held){
   if(!game.input.held(held.slice(5).toLowerCase()))globalThis.__touch(1,'start',.2,.5);
   globalThis.__touch(1,'move',...directions[held]);
  }
  step(ms);
  const s=globalThis.__tideReplayProbe=globalThis.readRelay();
  if(!s)return;
  for(const a of s.actions){
   if(a==='tap')for(const phase of ['start','end'])globalThis.__touch(2,phase,.64,.89);
   else if(a[0]==='+') held=a.slice(1);
   else {held=undefined;globalThis.__touch(1,'end',.2,.5);}
  }
 };
} else {
 // Stop on the fixed tick that reaches the target. Browser automation can
 // lag by multiple frames when the GPU is busy with a screenshot.
 game.onTick(()=>{
  const stop=stops[checkpoint];
  if(!stop || !stop[2]?.startsWith('-'))return;
  const key=stop[2].slice(1);
  if(game.input.held(key.slice(5).toLowerCase()) && stop[1](game.find('sub').position))
   globalThis.dispatchEvent(new KeyboardEvent('keyup',{code:key}));
 });
}
`;
const test = await bundleGame(entry, {
  plugins: [
    {
      name: 'relay-test',
      setup(api) {
        api.onLoad({ filter: /reef-relay[/\\]main\.ts$/ }, ({ path }) => ({
          contents: readFileSync(path, 'utf8') + '\n' + observer,
          loader: 'ts',
        }));
      },
    },
  ],
});
const report = { build: (await bundleGame(entry)).buildId, verificationBuild: test.buildId };
const tags =
  'start sail west north gate unlocked restore depart east home dock finish restart'.split(' ');

if (mode !== 'macos') {
  const dir = join(run, 'web');
  mkdirSync(dir);
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', (error) => {
      console.error(error.message);
      errors.push(error.message);
    });
    const files = {
      '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
      '/game.js': ['text/javascript', test.bundle],
      '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
      '/backend_bg.wasm': ['application/wasm', readFileSync('target/tide3d-three/backend_bg.wasm')],
    };
    await page.route('http://127.0.0.1/**', (r) => {
      const file = files[new URL(r.request().url()).pathname];
      return file ? r.fulfill({ contentType: file[0], body: file[1] }) : r.fulfill({ status: 404 });
    });
    report.web = [];
    for (let i = 0; i < 2; i++) {
      if (i) await page.reload();
      else await page.goto('http://127.0.0.1/');
      for (;;) {
        const handle = await page.waitForFunction(() => globalThis.readRelay?.(), null, {
          timeout: 15000,
        });
        const row = await handle.jsonValue();
        await handle.dispose();
        console.log('Web', row.capture);
        report.web.push(row);
        for (const a of row.actions) if (a.startsWith('-')) await page.keyboard.up(a.slice(1));
        await page.screenshot({ path: join(dir, row.capture + '.png') });
        for (const a of row.actions) {
          if (a === 'tap') await page.touchscreen.tap(819, 712);
          if (a.startsWith('+')) await page.keyboard.down(a.slice(1));
        }
        if (row.done) break;
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
if (mode !== 'web') {
  const dir = join(run, 'macos');
  const file = join(run, 'verify.js');
  mkdirSync(dir);
  writeFileSync(file, test.bundle);
  for (let i = 0; i < 2; i++)
    execFileSync('target/release/tide-view', [file], {
      env: { ...process.env, TIDE_SAVE_DIR: join(run, 'saves'), TIDE_VIEW_RECORD: dir },
      stdio: 'inherit',
      timeout: 40000,
    });
  report.macos = tags.map((tag) => {
    const { state, size, backend, surface } = JSON.parse(readFileSync(join(dir, tag + '.json')));
    writeFileSync(join(dir, tag + '.png'), png(readFileSync(join(dir, tag + '.rgba')), ...size));
    return { ...state, backend, size, surface };
  });
}
writeFileSync(join(run, 'report.json'), JSON.stringify(report, null, 2));
for (const rows of [report.web, report.macos].filter(Boolean)) {
  assert.deepEqual(
    rows.map((s) => s.capture),
    tags,
  );
  for (const row of rows) {
    assert.equal(row.saveError, false);
    assert.equal(row.overlayMeshes, 2);
    assert.ok(row.gpuSkins > 0);
    assert.ok(row.presses.every((a) => a === 'ping'));
    if (['west', 'gate', 'east', 'dock'].includes(row.capture)) assert.equal(row.near, true);
  }
  assert.equal(rows[5].presses.length, 3);
  assert.equal(rows.at(-1).presses.length, 4);
}
console.log('Verified', mode, tags.length, report.build);
