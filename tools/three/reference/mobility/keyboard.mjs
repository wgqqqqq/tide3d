// Exercise normal, uninstrumented Web bundles using the browser clock.
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from '../../../compare/browser.mjs';
import { runtimeFiles, publish, out } from './build.mjs';

const width = 1280,
  height = 800;
async function solaraKeys(page, dir, run) {
  const key = async (k, edge = 'press') => {
    run.actions.push([Date.now(), edge, k]);
    await page.keyboard[edge](k);
  };
  const state = () => page.evaluate(() => globalThis.solara());
  async function capture(name, condition) {
    await page.waitForFunction(condition, undefined, { timeout: 12000 });
    const before = await state();
    await page.screenshot({ path: join(dir, name + '.png') });
    const after = await state();
    console.log(
      run.host,
      name,
      before.state,
      before.ticks,
      after.ticks,
      before.kmh,
      before.manual,
      before.closed,
      before.flow.waiting,
    );
    run.states[name] = { before, after };
    return before;
  }
  await capture('grid', () => globalThis.solara?.().state === 'grid');
  await key('Enter');
  await capture('lights', () => solara().state === 'lights');
  await capture('moving', () => solara().state === 'race' && solara().kmh >= 68);
  await key('p');
  const pause = await capture('paused', () => solara().state === 'paused');
  await page.waitForTimeout(480);
  assert.deepEqual(await state(), pause);
  await key('p');
  await capture('resumed', () => solara().state === 'race');
  assert.ok((await state()).ticks > pause.ticks);
  await key('c');
  await capture('closed', () => solara().manual && solara().closed);
  await key('s', 'down');
  const stopped = await capture('braked', () => solara().kmh === 0 && solara().closed);
  await page.waitForTimeout(260);
  assert.equal((await state()).s, stopped.s);
  assert.ok((await state()).flow.tick > stopped.flow.tick);
  await key('s', 'up');
  await key('w', 'down');
  await capture('queue', () => solara().flow.waiting > 0 && solara().kmh > 20 && solara().closed);
  await key('c');
  await capture('open', () => solara().manual && !solara().closed);
  await key('w', 'up');
  await key('r');
  const reset = await capture('restart', () => solara().state === 'lights' && solara().ticks === 0);
  assert.equal(reset.s, -32);
  assert.equal(reset.flow.tick, 0);
  assert.equal(reset.manual, false);
  assert.equal(reset.closed, false);
  assert.equal(reset.hits, 0);
  await capture('restart-moving', () => solara().state === 'race' && solara().kmh > 55);
}
const digits = [
  '3e5149453e',
  '00427f4000',
  '4261514946',
  '2241494936',
  '1814127f10',
  '2745454539',
  '3e49494932',
  '0161110907',
  '3649494936',
  '264949493e',
];
// Match individual digits on the visible HUD, using the panel's five-column glyphs.
async function inspect({ encoded, digits }) {
  const image = new Image();
  image.src = 'data:image/png;base64,' + encoded;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  const color = (x, y) => {
    const i = (y * image.width + x) * 4;
    return Array.from(pixels.subarray(i, i + 3));
  };
  const digit = (x, y) => {
    let pattern = '';
    for (let i = 0; i < 5; i++) {
      let mask = 0;
      for (let j = 0; j < 7; j++) if (color(x + 4 * i + 2, y + 4 * j + 2)[1] > 155) mask |= 1 << j;
      pattern += mask.toString(16).padStart(2, '0');
    }
    const d = digits.indexOf(pattern);
    if (d < 0) throw Error('HUD digit not recognized at ' + x + ',' + y + ' (' + pattern + ')');
    return d;
  };
  const shipped = digit(935, 66) * 10 + digit(959, 66);
  const goal = digit(1007, 66) * 10 + digit(1031, 66);
  const clock = digit(1110, 66) * 10 + digit(1134, 66) + digit(1182, 66) * 0.1;
  const mint = ([r, g, b]) => r < 140 && g >= 205 && b > 170;
  const red = ([r, g, b]) => r > 200 && g < 135 && b < 135;
  const badge = color(450, 650);
  const complete = mint(badge) && mint(color(45, 730)) && shipped === goal;
  return { shipped, goal, clock, complete, closed: red(badge), idle: mint(color(45, 730)), badge };
}
// Decode in a separate blank tab, never in the game.
async function depotKeys(page, dir, report) {
  const reader = await browser.newPage();
  await page.bringToFront();
  const decode = (png) => reader.evaluate(inspect, { encoded: png.toString('base64'), digits });
  const start = Date.now();
  const key = async (k) => {
    report.actions.push([Date.now() - start, k]);
    await page.keyboard.press(k, { delay: 80 });
  };
  async function capture(name, predicate, timeout = 3500) {
    const dt = Date.now();
    do {
      await sleep(120);
      const png = await page.screenshot();
      let frame;
      try {
        frame = await decode(png);
      } catch (e) {
        if (Date.now() - dt > timeout) throw e;
        continue;
      }
      if (predicate(frame)) {
        writeFileSync(join(dir, name + '.png'), png);
        report.frames[name] = { ...frame, ms: Date.now() - start };
        console.log(name, JSON.stringify(report.frames[name]));
        return frame;
      }
    } while (Date.now() - dt < timeout);
    await page.screenshot({ path: join(dir, name + '-failed.png') });
    throw Error('Missing visible expected HUD for ' + name);
  }
  await page.waitForSelector('canvas:visible');
  for (const [n, goal] of [
    [6, 4],
    [100, 16],
  ]) {
    if (n === 100) await key('b');
    await capture(
      n + '-ready',
      (f) => f.goal === goal && f.shipped === 0 && f.idle && f.clock === 0,
      10000,
    );
    await key('Enter');
    await key('Space');
    await capture(n + '-closed', (f) => !f.idle && f.closed && f.clock > 0);
    if (n === 6) await key('c');
    await sleep(1800);
    await capture(n + '-queue', (f) => !f.idle && f.closed && f.clock > 1.2);
    if (n === 6) await key('c');
    await key('Space');
    await capture(n + '-reopen', (f) => !f.idle && !f.closed);
    await capture(n + '-shipped', (f) => f.shipped > 0 && f.shipped < goal, 18000);
    await capture(
      n + '-complete',
      (f) => f.complete && f.goal === goal && f.shipped === goal,
      18000,
    );
  }
  await key('r');
  await capture('100-reset', (f) => f.idle && f.shipped === 0 && f.clock === 0 && f.goal === 16);
  await key('b');
  await capture('6-reset', (f) => f.idle && f.shipped === 0 && f.clock === 0 && f.goal === 4);
  await reader.close();
}
const browser = await launch();
try {
  for (const [game, pure] of [
    ['solara', false],
    ['solara', true],
    ['warehouse', false],
  ]) {
    const host = pure ? 'three' : 'web',
      dir = join(out, 'keyboard', game, host),
      site = join(dir, 'site');
    mkdirSync(dir, { recursive: true });
    const build = await publish(game, pure, site);
    const expected = JSON.parse(readFileSync(join(out, game, host, 'result.json'), 'utf8'));
    assert.deepEqual(expected.runtime, runtimeFiles(host));
    assert.equal(build, expected.playable, 'Stale capture for ' + game + ' ' + host);
    const run = {
      game,
      host,
      build,
      browser: browser.version(),
      runtime: expected.runtime,
      actions: [],
      states: {},
      frames: {},
      errors: [],
    };
    const server = createServer((req, res) => {
      const name = req.url === '/' ? 'index.html' : req.url.slice(1);
      if (name === 'favicon.ico') return res.writeHead(204).end();
      const type = {
        'index.html': 'text/html',
        'game.js': 'text/javascript',
        'backend.js': 'text/javascript',
        'backend_bg.wasm': 'application/wasm',
      }[name];
      if (!type) return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(readFileSync(join(site, name)));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', (e) => run.errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') run.errors.push(m.text().slice(0, 300));
    });
    page.on('requestfailed', (r) => run.errors.push(r.url() + ' ' + r.failure().errorText));
    try {
      await page.goto('http://127.0.0.1:' + server.address().port + '/');
      await (game === 'solara' ? solaraKeys : depotKeys)(page, dir, run);
      assert.deepEqual(run.errors, []);
      run.passed = true;
    } finally {
      writeFileSync(join(dir, 'result.json'), JSON.stringify(run, null, 2) + '\n');
      await page.close();
      server.close();
    }
  }
} finally {
  await browser.close();
}
