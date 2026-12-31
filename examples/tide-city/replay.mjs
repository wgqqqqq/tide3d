import { launch } from '../../tools/compare/browser.mjs';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const record = process.argv[2] === 'video';
const b = await launch();
try {
  const p = await b.newPage({
    viewport: { width: record ? 1440 : 1180, height: record ? 810 : 670 },
  });
  const errors = [];
  p.on('pageerror', (e) => {
    console.log('error', e.message.slice(0, 400));
    errors.push(e);
  });
  await p.addInitScript((record) => {
    const raf = window.requestAnimationFrame.bind(window);
    let time = 0,
      q = [];
    if (record) {
      window.AudioContext = class extends OfflineAudioContext {
        constructor() {
          super(1, 48000 * 25, 48000);
          window.motor = this;
        }
        get currentTime() {
          return time * 0.001;
        }
      };
    }
    window.requestAnimationFrame = (f) => q.push(f);
    window.step = async (ms) => {
      time += ms;
      const next = q;
      q = [];
      next.forEach((f) => f(time));
      await new Promise((r) => raf(() => raf(r)));
    };
    window.ready = () => q.length > 0;
  }, record);
  await p.goto(pathToFileURL('target/tide-city/潮汐之城.html').href);
  await p.waitForFunction(() => window.ready(), null, { polling: 50, timeout: 15000 });
  let frame = 0;
  if (record) await mkdir('target/tide-city/clip', { recursive: true });
  async function advance(n, name) {
    for (let i = 0; i < n; i++) {
      await p.evaluate((ms) => window.step(ms), record ? 1000 / 30 : 100);
      if (record || (i === n - 1 && name))
        await p.screenshot({
          path:
            'target/tide-city/' +
            (record ? 'clip/' + String(frame++).padStart(4, '0') : name) +
            '.jpg',
          quality: record ? 95 : 91,
        });
    }
    if (name)
      console.log(
        name,
        await p.locator('#ui').getAttribute('data-mode'),
        await p.locator('#distance').textContent(),
      );
    if (errors.length) throw errors[0];
  }
  await advance(record ? 80 : 3, 'start');
  await p.keyboard.press('b');
  await advance(record ? 110 : 37, 'dock');
  await advance(record ? 150 : 50, 'cross');
  await advance(record ? 126 : 42, 'east');
  await advance(record ? 90 : 30, 'sign');
  await advance(record ? 112 : 37, 'almost');
  await advance(record ? 65 : 22, 'end');
  assert.equal(await p.locator('#ui').getAttribute('data-mode'), 'win');
  const result = await p.locator('#report').innerText();
  assert.match(result, /信标 3 \/ 3.*碰撞 0 次/);
  console.log(result);
  if (!record) {
    // Drive with actual key down/up events. At full speed these turns line up with the passing gaps.
    const keys = p.keyboard;
    await keys.press('r');
    await keys.down('w');
    const ticks = async (n) => {
      while (n > 0) {
        const count = Math.min(n, 6);
        await p.evaluate((ms) => window.step(ms), (count * 1000) / 60 + 0.000001);
        n -= count;
      }
    };
    await ticks(301);
    await keys.down('a');
    await ticks(30);
    await keys.up('a');
    await ticks(372);
    await keys.down('d');
    await ticks(31);
    await keys.up('d');
    await ticks(486);
    await keys.up('w');
    assert.equal(await p.locator('#ui').getAttribute('data-mode'), 'win');
    const manual = await p.locator('#report').innerText();
    console.log('key input:', manual);
    assert.match(manual, /信标 3 \/ 3.*碰撞 0 次/);
    // Drive into the barricade and keep the throttle down. Check both HUD and recovery.
    await keys.press('r');
    await keys.down('w');
    await advance(84, 'impact');
    assert.match(await p.locator('#msg').innerText(), /路障.*−1/);
    await advance(15, 'blocked');
    assert.match(await p.locator('#speed').textContent(), /^0KM/);
    assert.match(await p.locator('#msg').innerText(), /左转/);
    await keys.press('a');
    await ticks(4);
    await advance(6, 'reverse');
    assert.match(await p.locator('#msg').innerText(), /倒车/);
    await advance(59, 'clear');
    assert.ok(parseInt((await p.locator('#distance').textContent()).match(/\d+/)[0]) < 315);
    await keys.up('w');
    await keys.press('Escape');
    await advance(1);
    assert.match(await p.locator('#report').innerText(), /碰撞 1 次/);
    // Cut in ahead of a truck and brake to a complete stop.
    await keys.press('r');
    await keys.down('w');
    await ticks(243);
    await keys.down('d');
    await ticks(31);
    await keys.up('d');
    await ticks(3);
    await keys.up('w');
    await keys.down('Space');
    await advance(45, 'following');
    await keys.up('Space');
    await keys.press('Escape');
    await advance(1);
    assert.match(await p.locator('#report').innerText(), /碰撞 0 次/);
    // Rear-end a truck, check speed matching and a single penalty.
    await keys.press('r');
    await keys.down('w');
    await keys.down('d');
    await ticks(65);
    await keys.up('d');
    await advance(40, 'truck');
    assert.match(await p.locator('#speed').textContent(), /^36KM/);
    await keys.up('w');
    await keys.press('Escape');
    await advance(1);
    assert.match(await p.locator('#report').innerText(), /碰撞 1 次/);
    assert.deepEqual(errors, []);
  }
  if (record) {
    const audio = await p.evaluate(async () => {
      const b = await window.motor.startRendering(),
        bytes = new Uint8Array(b.getChannelData(0).buffer);
      let str = '';
      for (let i = 0; i < bytes.length; i += 16384)
        str += String.fromCharCode(...bytes.subarray(i, i + 16384));
      return btoa(str);
    });
    await writeFile('target/tide-city/drive.f32', Buffer.from(audio, 'base64'));
  }
} finally {
  await b.close();
}
