// Lightweight contract checks. No upstream game checkout or GPU needed.
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const engine = pathToFileURL(resolve('packages/engine') + '/').href;
const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === '@tide3d/three') return { shortCircuit: true, url: core };
    if (name === '@tide3d/engine')
      return {
        shortCircuit: true,
        url:
          'data:text/javascript,' +
          encodeURIComponent(
            "export {GameAudio} from '" +
              engine +
              "audio.js';export {GamePanel} from '" +
              engine +
              "ui.js';",
          ),
      };
    return next(name, context);
  },
});
const T = await import(core);
const { AudioBus } = await import('./city-live.js');
const { createCampusUI } = await import('./city-live-ui.js');

test('campus FX unlock, mute, pause, transition from scooter to skateboard and teardown', () => {
  const events = new EventTarget();
  const packets = [],
    effects = [];
  let stops = 0;
  globalThis.addEventListener = events.addEventListener.bind(events);
  globalThis.removeEventListener = events.removeEventListener.bind(events);
  globalThis.__tideHost = {
    native: true,
    stopSounds() {
      stops++;
    },
    playSound(...args) {
      effects.push(args);
      return true;
    },
    sustainSounds(packet) {
      packets.push(packet);
      return true;
    },
  };
  try {
    const game = { options: { volume: 0.6 }, p: { ride: { kind: 'scooter' } }, currentSpeed: 6 };
    const audio = new AudioBus(game);
    audio.play('start');
    assert.equal(effects.length, 0);
    audio.unlock();
    audio.play('start');
    audio.update(0.05, false);
    assert.equal(packets.at(-1).length, 8);
    audio.update(0.05, true);
    assert.equal(packets.at(-1).length, 0);
    game.p.ride.kind = 'board';
    audio.update(0.05, false);
    assert.equal(packets.at(-1).length, 4);
    audio.silence(true);
    audio.play('ring');
    assert.equal(stops, 1);
    audio.silence(false);
    audio.play('success');
    assert.deepEqual(audio.stats().events, { start: 1, success: 1 });
    events.dispatchEvent(new Event('pagehide'));
    assert.equal(stops, 2);
  } finally {
    delete globalThis.__tideHost;
    delete globalThis.addEventListener;
    delete globalThis.removeEventListener;
  }
});

test('native campus controls use the current overlay only and leave scene children intact', () => {
  const map = { style: {} };
  globalThis.document = {
    createElement: () => ({}),
    getElementById: (id) => (id === 'big-map' ? map : null),
  };
  try {
    const ui = createCampusUI();
    const camera = new T.PerspectiveCamera(65, 1.6, 0.2, 100);
    const scene = new T.Scene();
    const marker = new T.Group();
    scene.add(marker);
    const c = {
      mode: () => 'title',
      panel: { current: null },
      g: { progress: 0, journal: { score: 0 }, options: {} },
    };
    const clear = ui.show(c, false, scene, camera);
    assert.deepEqual(map.style, { width: '960px', height: '600px' });
    assert.equal(ui.hit(270 / 1600, 635 / 1000), 'start');
    assert.equal(ui.hit(1510 / 1600, 55 / 1000), 'muteFx');
    assert.equal(ui.hit(0.5, 0.5), undefined);
    clear();
    assert.deepEqual(scene.children, [marker]);
    c.mode = () => 'panel';
    c.panel.current = 'pause';
    const close = ui.show(c, true, scene, camera);
    assert.equal(ui.hit(270 / 1600, 410 / 1000), 'back');
    assert.equal(ui.hit(270 / 1600, 635 / 1000), 'leave');
    close();
    ui.dispose();
    assert.deepEqual(scene.children, [marker]);
  } finally {
    delete globalThis.document;
  }
});

const checkout = process.env.TIDE_CITY_LIVE;
test(
  'ordinary campus WebGPU builds accept keyboard and pointer controls and restore saves',
  {
    skip: checkout ? false : 'set TIDE_CITY_LIVE to the pinned campus checkout',
    timeout: 240000,
  },
  async (t) => {
    const { pack, serve } = await import('./play.mjs');
    const { launch } = await import('../../compare/browser.mjs');
    const { mkdir, mkdtemp, rm } = await import('node:fs/promises');
    const root = resolve('target/reference/play');
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(root + '/city-controls-');
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { url, server } = await serve(await pack('city', resolve(checkout), dir));
    t.after(() => server.close());
    const browser = await launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1152, height: 720 },
        serviceWorkers: 'block',
      });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const wait = (fn) => page.waitForFunction(fn, null, { timeout: 90000 });
      const ready = async () => {
        await wait(
          () => window.client?.mode() === 'title' && document.querySelector('#load').hidden,
        );
        assert.ok(await page.evaluate(() => !window.__capture && !window.__tideReplayProbe));
      };
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await ready();
      await page.locator('#title [data-act=start]').click();
      await wait(() => client.mode() === 'game');
      await page.keyboard.down('Shift');
      await page.keyboard.down('w');
      await wait(() => client.g.journal.km > 0.016);
      await page.keyboard.up('w');
      await page.keyboard.up('Shift');
      for (const weather of ['rain', 'mist', 'fall', 'spring']) {
        await page.keyboard.press('t');
        await page.waitForFunction((expected) => client.g.options.weather === expected, weather);
      }
      await page.keyboard.press('Escape');
      await wait(() => client.panel.current === 'pause');
      await page.locator('#panel-root [data-act=leave]').click();
      await page.locator('#panel-root [data-act=exit]').click();
      await wait(() => client.mode() === 'title');
      const saved = await page.evaluate(
        () => JSON.parse(localStorage.getItem('yuquan.v1.journal')).km,
      );
      assert.ok(saved > 0.015);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready();
      assert.deepEqual(await page.evaluate(() => [client.g.journal.km, client.g.options.weather]), [
        saved,
        'spring',
      ]);
      await page.keyboard.press('Enter');
      await wait(() => client.mode() === 'game');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
