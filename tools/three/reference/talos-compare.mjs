// Run from the repository root after building the Tide SDK and tide-js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync as read,
  writeFileSync as write,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from '../../compare/browser.mjs';
import { png } from '../../compare/frame-metrics.mjs';
import { bundleGame } from '../native/game-bundle.mjs';
import { captureWeb, frameDiff, width, height } from './capture-run.mjs';

const root = resolve(process.env.TALOS_COMPARE_OUT || 'target/talos-hdr');
const file = (...parts) => join(root, ...parts);
const load = (path) => JSON.parse(read(path));
for (const dir of ['three', 'web', 'metal']) mkdirSync(file(dir), { recursive: true });

function validateView(state, three) {
  const { ao, bloom, ssr } = three;
  assert.deepEqual(state.geometry, three.geometry);
  assert.deepEqual(state.shadowSize, three.shadow.mapSize);
  assert.deepEqual({ fov: state.fov, near: state.near, far: state.far }, three.camera);
  assert.deepEqual(state.ao, [ao.radius, ao.scale, ao.thickness]);
  assert.deepEqual(state.ssr, [
    ssr.quality,
    ssr.maxDistance,
    ssr.thickness,
    ssr.blurQuality,
    ssr.binaryRefine,
  ]);
  assert.deepEqual(state.bloom, [bloom.sameNumber, bloom.radius, bloom.threshold]);
  assert.equal(state.exposure, three.exposure);
  assert.deepEqual(
    { eye: state.eye, target: state.target },
    three.views[state.tag] || three.views.hero,
  );
}

async function capture() {
  const { bundle, buildId } = await bundleGame('examples/talos-anchor/main.ts', {
    before: ['tools/three/reference/talos-probe.js'],
  });
  const entry = file('probe.js');
  write(entry, bundle);
  execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [
    '--record',
    entry,
    file('metal'),
    String(width),
    String(height),
    '32',
  ]);
  const web = await captureWeb(
    file('web'),
    bundle,
    false,
    null,
    read('tools/three/native/game.html'),
  );
  execFileSync(process.execPath, ['tools/three/reference/talos-upstream.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, TALOS_UPSTREAM_OUT: file('three') },
  });
  const three = load(file('three', 'report.json'));
  assert.equal(three.width, width);
  assert.equal(three.height, height);
  assert.equal(three.steps, 144);
  assert.equal(three.browser, web.browser);
  const report = {
    width,
    height,
    steps: three.steps,
    buildId,
    three,
    backend: web.backend,
    views: {},
    effects: {},
  };
  const browser = await launch();
  try {
    const page = await browser.newPage();
    const compare = (a, b, rect) =>
      frameDiff(page, file(a + '.png'), file(b + '.png'), width, height, rect);
    for (const [capture, state] of Object.entries(web.states)) {
      const { mode, tag, disabled } = state;
      const native = load(file('metal', capture + '.json'));
      assert.equal(native.backend, 'Metal');
      assert.equal(native.surface, false);
      assert.deepEqual(native.state, state);
      validateView(state, three);
      write(
        file('metal', capture + '.png'),
        png(read(file('metal', capture + '.rgba')), width, height),
      );
      const metal = 'metal/' + capture,
        web = 'web/' + capture;
      const diff = await compare(metal, web);
      assert.ok(diff.mae < 1, capture + ' ' + JSON.stringify(diff));
      const stats = (report.views[capture] = { ...state, crossHost: diff });
      if (mode === 'ssr' && three.views[tag]) {
        stats.vsUpstream = await compare('three/' + tag, metal);
        stats.lower = await compare('three/' + tag, metal, three.lowerRegion);
        if (tag === 'hero') stats.sameNumber = await compare('three/same-number', metal);
      }
      if (disabled || tag === 'restored') {
        const changes = (report.effects[capture] = {});
        for (const host of ['metal', 'web']) {
          const diff = (changes[host] = await compare(
            host + '/' + mode + '-hero',
            host + '/' + capture,
          ));
          if (disabled) assert.ok(diff.pixelsOver2 > 500, capture + ' ' + JSON.stringify(diff));
          else assert.equal(diff.pixelsOver2, 0, 'Drift after restoring ' + mode);
        }
      }
      console.log(capture, diff.mae, stats.vsUpstream?.mae ?? '');
    }
    assert.ok(web.states['planar-restored']?.done);
    write(file('report.json'), JSON.stringify(report, null, 2) + '\n');
  } finally {
    await browser.close();
  }
}
// High-resolution source frames, no upscaling or sharpening of the 800p images.
async function highResolution() {
  const dir = file('high');
  mkdirSync(dir, { recursive: true });
  const flag = join(dir, 'config.js');
  write(flag, 'globalThis.__talosHigh = true;');
  const { bundle, buildId } = await bundleGame('examples/talos-anchor/main.ts', {
    before: [flag, 'tools/three/reference/talos-probe.js'],
  });
  const entry = join(dir, 'probe.js');
  write(entry, bundle);
  execFileSync(process.env.TIDE_JS_BIN || 'target/release/tide-js', [
    '--record',
    entry,
    dir,
    '2560',
    '1600',
    '12',
  ]);
  execFileSync(process.execPath, ['tools/three/reference/talos-upstream.mjs', '--high'], {
    stdio: 'inherit',
    env: { ...process.env, TALOS_UPSTREAM_OUT: dir },
  });
  const three = load(join(dir, 'report.json'));
  const stats = { buildId, three, views: {} };
  const browser = await launch();
  try {
    const page = await browser.newPage();
    for (const tag of Object.keys(three.views)) {
      for (const mode of ['planar', 'ssr']) {
        const name = join(dir, mode + '-' + tag);
        const { state, size, backend, surface } = load(name + '.json');
        assert.equal(backend, 'Metal');
        assert.equal(surface, false);
        assert.deepEqual(size, [three.width, three.height]);
        validateView(state, three);
        write(name + '.png', png(read(name + '.rgba'), ...size));
        if (mode === 'ssr')
          stats.views[tag] = await frameDiff(page, join(dir, tag + '.png'), name + '.png', ...size);
      }
    }
    write(join(dir, 'comparison.json'), JSON.stringify(stats, null, 2) + '\n');
  } finally {
    await browser.close();
  }
}
const task = process.argv[2] || 'all';
assert.ok(['all', 'capture', 'high', 'gallery'].includes(task), 'Unknown comparison command');
if (['all', 'capture'].includes(task)) await capture();
if (['all', 'high'].includes(task)) await highResolution();

async function gallery() {
  const hallway = resolve('target/hdr-hallway');
  const hall = load(join(hallway, 'report.json'));
  const base = load(file('report.json'));
  const high = load(file('high', 'comparison.json'));
  const before = process.env.TALOS_BEFORE;
  assert.equal(hall.revision, base.three.revision);
  assert.equal(high.three.revision, base.three.revision);
  assert.deepEqual(high.three.views, base.three.views);
  mkdirSync(file('hall'), { recursive: true });
  const files = ['report.json', 'same-number-three.png'];
  for (const tag of ['full', 'oblique', 'no-ao', 'no-bloom', 'no-ssr']) {
    for (const host of ['three', 'web', 'metal']) files.push(tag + '-' + host + '.png');
  }
  for (const name of files) copyFileSync(join(hallway, name), file('hall', name));
  if (before) {
    mkdirSync(file('before'), { recursive: true });
    for (const tag of Object.keys(base.three.views))
      copyFileSync(join(before, tag + '.png'), file('before', tag + '.png'));
  }
  const benchPath = resolve('target/hdr-hallway-bench/report.json');
  const perf = existsSync(benchPath) ? load(benchPath) : null;
  const bench =
    perf?.buildId === hall.buildId && perf?.webBackend === hall.webBackend ? perf : null;
  if (bench) copyFileSync(benchPath, file('hall', 'bench.json'));
  const data = JSON.stringify({
    bench,
    base,
    high,
    hall,
    before: !!before,
    motion: existsSync(file('compare.mp4')),
  }).replaceAll('<', '\\u003c');
  const html = read(new URL('./talos-compare.html', import.meta.url), 'utf8');
  write(
    file('index.html'),
    html.replace('__CAPTURE_DATA__', () => data),
  );
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 970 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const url = pathToFileURL(file('index.html')).href;
    await page.goto(url);
    const ready = () =>
      page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
    await ready();
    await page.screenshot({ path: file('gallery.png'), fullPage: true });
    // Exercise every local A/B pair. This must work without a server or external requests.
    for (const viewport of [
      { width: 1440, height: 970 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      const sources = await page.evaluate(() => {
        const paths = new Set();
        for (const button of document.querySelectorAll('nav button')) {
          button.click();
          for (const option of [...pair.options]) {
            pair.value = option.value;
            refresh();
            for (const item of [...res.options]) {
              if (item.disabled) continue;
              res.value = item.value;
              refresh();
              for (const image of [$('left'), $('right')]) paths.add(image.getAttribute('src'));
            }
          }
        }
        return [...paths];
      });
      for (const path of sources) assert.ok(existsSync(file(path)), path);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.click('#onlyB');
      assert.equal(await page.inputValue('#slider'), '0');
      await page.click('#reset');
      assert.equal(await page.inputValue('#slider'), '50');
    }
    await page.setViewportSize({ width: 1603, height: 1003 });
    await page.goto(url + '#sheet');
    await page.reload();
    await ready();
    await page.locator('#sheet').screenshot({ path: file('comparison.png') });
    assert.deepEqual(errors, []);
    console.log(file('index.html'));
  } finally {
    await browser.close();
  }
}
if (task === 'all')
  execFileSync(process.execPath, ['tools/three/reference/hallway-control.mjs'], {
    stdio: 'inherit',
  });
if (task === 'gallery' || task === 'all') await gallery();
