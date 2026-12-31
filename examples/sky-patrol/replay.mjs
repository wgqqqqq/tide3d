import { launch } from '../../tools/compare/browser.mjs';
import { pathToFileURL } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const root = 'target/sky-patrol/';
const record = process.argv.includes('--video');
let frame = 0;
if (record) await mkdir(root + 'frames', { recursive: true });
const events = JSON.parse(await readFile('examples/sky-patrol/win.json', 'utf8')).events;
const b = await launch();
try {
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 360)));
  p.on('console', (e) => {
    if (/validation error|device lost/i.test(e.text())) errors.push(e.text().slice(0, 240));
  });
  await p.addInitScript(() => {
    let time = 0,
      q = [];
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (fn) => q.push(fn);
    window.ready = () => q.length > 0;
    window.advance = async (ticks) => {
      time += (ticks * 1000) / 60;
      const next = q;
      q = [];
      for (const f of next) f(time);
      await new Promise((r) => raf(() => raf(r)));
    };
  });
  await p.goto(pathToFileURL(root + '南港夜航.html').href);
  await p.waitForFunction(() => window.ready(), null, { polling: 50, timeout: 15000 });
  const shot = async (label) => {
    await p.screenshot({ path: root + label + '.jpg', quality: 94 });
    console.log(label);
    assert.deepEqual(errors, []);
  };
  const capture = async () =>
    p.screenshot({
      path: root + 'frames/' + String(frame++).padStart(4, '0') + '.jpg',
      quality: 94,
    });
  await p.evaluate(() => window.advance(0));
  await shot('title');
  if (record)
    for (let i = 0; i < 54; i++) {
      await p.evaluate(() => window.advance(2));
      await capture();
    }
  const map = { start: 'Enter', left: 'a', right: 'd', up: 'w', down: 's' };
  const frames = {
    66: 'harbor',
    197: 'turn',
    462: 'crane',
    612: 'gate',
    750: 'barge',
    921: 'return',
    1210: 'win',
  };
  let tick = 0;
  while (tick < 1210) {
    while (events[0]?.tick === tick + 1) {
      const { action, pressed } = events.shift();
      await p.keyboard[pressed ? 'down' : 'up'](map[action]);
    }
    const step = Math.min(
      record ? 2 - (tick % 2) : 6,
      (events[0]?.tick ?? 1211) - tick - 1,
      Number(Object.keys(frames).find((t) => +t > tick)) - tick,
    );
    assert.ok(step > 0);
    await p.evaluate((n) => window.advance(n), step);
    tick += step;
    if (record && tick % 2 === 0) await capture();
    if (frames[tick]) await shot(frames[tick]);
  }
  if (record)
    for (let i = 0; i < 50; i++) {
      await p.evaluate(() => window.advance(2));
      await capture();
    }
  for (const key of Object.values(map)) await p.keyboard.up(key);
  const run = async (ticks) => {
    for (let i = 0; i < ticks; i += 6)
      await p.evaluate((n) => window.advance(n), Math.min(6, ticks - i));
  };
  await p.keyboard.press('r');
  await run(300);
  await shot('hit');
  await run(240);
  await shot('lost');
  await p.mouse.click(648, 500);
  await run(34);
  await shot('retry');
  assert.deepEqual(errors, []);
} finally {
  await b.close();
}
