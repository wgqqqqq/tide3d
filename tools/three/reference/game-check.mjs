// Attach an observer to a test bundle only. The distributed games have no test hooks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const observer = (gap) => `
const native=globalThis.__tideHost.native;
const held=new Set();
function pressKey(code,down){
 if(held.has(code)===down)return;
 if(down)held.add(code);else held.delete(code);
 if(native)globalThis.__keyboard(code,down);
 else globalThis.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
}
function tap(code){pressKey(code,true);pressKey(code,false);}
let check=0, last=0;
globalThis.readCheck=()=>{
 if(game.tick-last<4||!game.renderer?.info.tide||check>=stops.length)return null;
 const [capture, matches, next]=stops[check];
 const s=read();
 if(game.tick-last>${gap})throw Error('Timeout at '+capture+' '+JSON.stringify(s));
 if(!matches(s))return null;
 last=game.tick;
 if(native) next?.(); else globalThis.finishCheck=next;
 return {...s,tick:last,capture,done:++check===stops.length};
};
if(native){
 const step=globalThis.__step;
 globalThis.__step=ms=>{step(ms);globalThis.__tideReplayProbe=globalThis.readCheck()};
}
`;
export async function checkGame(name, driver, tags, validate, limits = {}) {
  // Opt in for long real-time rounds. Preserve the tighter budgets of small labs.
  const { gapTicks = 480, waitMs = 20000, nativeMs = 90000 } = limits;
  for (const limit of [gapTicks, waitMs, nativeMs])
    assert.ok(Number.isSafeInteger(limit) && limit > 0);
  const mode = process.argv[2] ?? 'all';
  assert.ok(['all', 'macos', 'web'].includes(mode));
  const entry = 'examples/' + name + '/main.ts';
  const out = resolve('target', name + '-check');
  mkdirSync(out, { recursive: true });
  const run = mkdtempSync(join(out, 'run-'));
  console.log(run);
  const test = await bundleGame(entry, {
    plugins: [
      {
        name: 'check-game',
        setup(api) {
          api.onLoad({ filter: /main\.ts$/ }, ({ path }) =>
            path === resolve(entry)
              ? {
                  contents: readFileSync(path, 'utf8') + '\n' + driver + '\n' + observer(gapTicks),
                  loader: 'ts',
                }
              : undefined,
          );
        },
      },
    ],
  });
  const report = { build: (await bundleGame(entry)).buildId, verificationBuild: test.buildId };
  if (mode !== 'macos') {
    const dir = join(run, 'web');
    mkdirSync(dir);
    const browser = await launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', (e) => {
        errors.push(e.message);
        if (errors.length === 1) console.error(e.message);
      });
      const files = {
        '/': ['text/html; charset=utf-8', readFileSync('tools/three/native/game.html')],
        '/game.js': ['text/javascript', test.bundle],
        '/backend.js': ['text/javascript', readFileSync('target/tide3d-three/backend.js')],
        '/backend_bg.wasm': [
          'application/wasm',
          readFileSync('target/tide3d-three/backend_bg.wasm'),
        ],
      };
      await page.route('http://127.0.0.1/**', (r) => {
        const file = files[new URL(r.request().url()).pathname];
        return file
          ? r.fulfill({ contentType: file[0], body: file[1] })
          : r.fulfill({ status: 404 });
      });
      await page.goto('http://127.0.0.1/');
      await page.waitForFunction(() => !!globalThis.readCheck);
      await page.keyboard.press('Shift');
      report.web = [];
      for (;;) {
        const handle = await page.waitForFunction(() => globalThis.readCheck(), null, {
          timeout: waitMs,
        });
        const row = await handle.jsonValue();
        await handle.dispose();
        console.log('Web', row.capture, row.tick);
        report.web.push(row);
        await page.screenshot({ path: join(dir, row.capture + '.png') });
        await page.evaluate(() => globalThis.finishCheck?.());
        if (row.done) break;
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
    execFileSync('target/release/tide-view', [file], {
      // The driver owns all input edges, including held keys. Ignore real
      // window focus and input, and only advance while the surface is visible.
      env: {
        ...process.env,
        TIDE_SAVE_DIR: join(run, 'saves'),
        TIDE_VIEW_RECORD: dir,
        TIDE_VIEW_SURFACE_REPLAY: '1',
      },
      stdio: 'inherit',
      timeout: nativeMs,
    });
    report.macos = tags.map((tag) => {
      const { state, size, backend, surface, draws, instances } = JSON.parse(
        readFileSync(join(dir, tag + '.json')),
      );
      writeFileSync(join(dir, tag + '.png'), png(readFileSync(join(dir, tag + '.rgba')), ...size));
      return { ...state, backend, size, surface, draws, instances };
    });
  }
  writeFileSync(join(run, 'report.json'), JSON.stringify(report, null, 2));
  for (const rows of [report.web, report.macos].filter(Boolean)) {
    assert.deepEqual(
      rows.map((s) => s.capture),
      tags,
    );
    validate(rows);
  }
  console.log('Verified', mode, tags.length, report.build);
  return { run, report };
}
