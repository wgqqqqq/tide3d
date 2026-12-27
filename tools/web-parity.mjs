// End-to-end check against an already-running local island host. See web-parity.md.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [url, log, output] = process.argv.slice(2);
assert(
  url && log,
  'Usage: node tools/web-parity.mjs <local URL> <native replay log> [output directory]',
);
const site = new URL(url);
site.searchParams.set('verify', '1');
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname) && /^https?:$/.test(site.protocol),
  'Use a local HTTP server on localhost, 127.0.0.1 or [::1]',
);

function matrix(json) {
  const values = JSON.parse(json);
  assert(
    Array.isArray(values) && values.length === 16 && values.every(Number.isFinite),
    'Expected 16 finite numbers in a column-major transform',
  );
  return values;
}

function error(a, b) {
  return Math.max(...a.map((value, i) => Math.abs(value - b[i])));
}

const match = (await readFile(log, 'utf8')).match(/^TIDE3D_REPLAY=(\[.*\])\s*$/m);
assert(match, 'Run the desktop island with --replay and save its stdout first');
const native = matrix(match[1]);
if (output) await mkdir(output, { recursive: true });

const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const software = process.env.SWIFTSHADER === '1';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  headless: process.env.HEADFUL !== '1',
  args: software
    ? [
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
        '--use-vulkan=swiftshader',
      ]
    : [],
});
const desktop = { width: 1280, height: 800 };
const page = await browser.newPage({ viewport: desktop, deviceScaleFactor: 1, hasTouch: true });
const canvas = page.locator('canvas#island');
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (msg) => {
  if (
    msg.type() === 'error' ||
    /GPUValidationError|uncaptured.*error|device lost/i.test(msg.text())
  ) {
    errors.push(msg.text());
  }
});
page.on('crash', () => errors.push('Renderer crashed'));

async function state() {
  const { width, height, data, pier } = await canvas.evaluate((c) => {
    // Read the projection from the Rust camera used for rendering.
    const marker = document.getElementById('berth').style;
    return {
      width: c.width,
      height: c.height,
      data: { ...c.dataset },
      pier: [parseFloat(marker.left), parseFloat(marker.top)],
    };
  });
  return {
    width,
    height,
    frames: Number(data.frames),
    pier,
    replay: data.replay,
    docked: data.docked === 'true',
    matrix: matrix(data.matrix),
  };
}

function pierRadius({ pier: [x, y] }) {
  return Math.hypot(x - 50, y - 50);
}

async function checkMobileLayout() {
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  mobile.on('pageerror', (e) => errors.push(e.message));
  // Exercise regular play without per-frame matrix instrumentation.
  const url = new URL(site);
  url.searchParams.delete('verify');
  await mobile.goto(url.href);
  await mobile.waitForSelector('#island[data-ready=true]');
  const size = () => mobile.locator('#island').evaluate((c) => [c.width, c.height]);
  const portrait = await size();
  assert.deepEqual(portrait, [780, 1688]);
  assert.equal(await mobile.locator('#island').getAttribute('data-matrix'), null);
  if (output) await mobile.screenshot({ path: join(output, 'phone.png'), scale: 'css' });
  await mobile.tap('#help');
  await mobile.tap('#instructions button');
  await mobile.tap('#replay');
  await mobile.waitForSelector('#island[data-replay=done]');
  await mobile.setViewportSize({ width: 844, height: 390 });
  await mobile.tap('#reset');
  await mobile.waitForFunction(() => document.querySelector('#island').width === 1688);
  const landscape = await size();
  assert.deepEqual(landscape, [1688, 780]);
  if (output) await mobile.screenshot({ path: join(output, 'landscape.png'), scale: 'css' });
  await mobile.close();
  return { portrait, landscape };
}

async function checkMissingWebGPU() {
  const unsupported = await browser.newPage();
  await unsupported.addInitScript(() =>
    Object.defineProperty(navigator, 'gpu', { value: undefined }),
  );
  await unsupported.goto(site.href);
  await unsupported.waitForSelector('#retry:visible');
  assert.match(await unsupported.textContent('#status'), /WebGPU/);
  assert(await unsupported.locator('#stick').isHidden());
  await unsupported.close();
}

// Wait for the host to publish a new GPU submission and the specified effect.
async function changed(previous, description, test, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let current;
  do {
    assert.deepEqual(errors, []);
    current = await state();
    if (current.frames > previous.frames && test(current)) return current;
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error(`No ${description} after frame ${previous.frames}: ${JSON.stringify(current)}`);
}

// A WebGPU drawing buffer can be cleared after presentation. Capture the
// compositor output, then decode the PNG with the browser's own image decoder.
async function picture(name) {
  const png = await canvas.screenshot();
  if (output) await writeFile(join(output, name + '.png'), png);
  const colors = await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const ctx = new OffscreenCanvas(256, 160).getContext('2d');
    ctx.drawImage(image, 0, 0, 256, 160);
    image.close();
    const pixels = ctx.getImageData(0, 0, 256, 160).data;
    let sea = 0,
      roof = 0,
      grass = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2];
      if (b > 120 && g > 70 && b > r + 55 && g > r + 40) sea++;
      if (r > 155 && g < 120 && b < 112 && r > g + 60) roof++;
      if (g > 120 && g > r + 12 && g > b + 48) grass++;
    }
    return { sea, roof, grass };
  }, png.toString('base64'));
  assert(
    colors.sea > 7000 && colors.roof > 30 && colors.grass > 50,
    `${name}: missing ocean, red roof or grass: ${JSON.stringify(colors)}`,
  );
  return colors;
}

try {
  await page.goto(site.href, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      document.querySelector('canvas#island')?.dataset.ready === 'true' ||
      document.querySelector('#retry:not([hidden])'),
    undefined,
    { timeout: 60000 },
  );
  assert.equal(await canvas.getAttribute('data-ready'), 'true', 'Island startup failed');
  const gpu = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return null;
    const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info ?? {};
    return {
      vendor,
      architecture,
      device,
      description,
      isFallbackAdapter,
      host: document.querySelector('canvas#island').dataset.adapter,
    };
  });
  assert(gpu, 'WebGPU adapter unavailable');
  const fallback =
    gpu.isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(JSON.stringify(gpu));
  console.log('Chromium', browser.version(), 'WebGPU', gpu);
  assert(
    !fallback || software,
    'Software adapter detected. Set SWIFTSHADER=1 to explicitly test software.',
  );
  const initial = await state();
  assert(initial.frames > 0 && initial.pier.every(Number.isFinite));
  assert(error(native, initial.matrix) > 1e-4, 'Replay should move the boat');
  const colors = await picture('desktop');

  await canvas.focus();
  await page.keyboard.down('ArrowLeft');
  let moved;
  try {
    moved = await changed(
      initial,
      'boat motion',
      (s) => Math.hypot(s.matrix[12] - initial.matrix[12], s.matrix[14] - initial.matrix[14]) > 0.1,
    );
  } finally {
    await page.keyboard.up('ArrowLeft');
  }
  await page.locator('#reset').click();
  const reset = await changed(moved, 'reset', (s) => error(s.matrix, initial.matrix) <= 1e-5);

  const box = await canvas.boundingBox();
  assert(box);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y, { steps: 8 });
  await page.mouse.up();
  const orbit = await changed(reset, 'camera orbit', (s) => error(s.pier, reset.pier) > 1);
  await page.mouse.wheel(0, -120);
  const zoom = await changed(orbit, 'camera zoom', (s) => pierRadius(s) > pierRadius(orbit) * 1.1);

  await page.setViewportSize({ width: 560, height: 840 });
  const portrait = await changed(
    zoom,
    'canvas resize',
    (s) => s.width > 0 && s.height > 0 && s.width < zoom.width,
  );
  const portraitColors = await picture('portrait');
  const stick = await page.locator('#stick').boundingBox();
  assert(stick, 'The steering control must be visible in portrait');
  const cx = stick.x + stick.width / 2,
    cy = stick.y + stick.height / 2;
  // Chromium delivers these as touch pointers. Exercise the control and
  // pinch gesture independently of the desktop mouse path.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, touchPoints = []) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', [{ x: cx, y: cy }]);
  let steered;
  try {
    await touch('touchMove', [{ x: cx - stick.width * 0.33, y: cy }]);
    steered = await changed(
      portrait,
      'touch steering',
      (s) =>
        Math.hypot(s.matrix[12] - portrait.matrix[12], s.matrix[14] - portrait.matrix[14]) > 0.1,
    );
  } finally {
    await touch('touchEnd');
  }
  await touch('touchStart', [
    { x: 200, y: 420, id: 1 },
    { x: 350, y: 420, id: 2 },
  ]);
  let pinched;
  try {
    await touch('touchMove', [
      { x: 235, y: 420, id: 1 },
      { x: 315, y: 420, id: 2 },
    ]);
    pinched = await changed(
      steered,
      'pinch zoom',
      (s) => pierRadius(s) < pierRadius(steered) * 0.9,
    );
  } finally {
    await touch('touchEnd');
  }
  await cdp.detach();
  await page.setViewportSize(desktop);
  const restored = await changed(
    pinched,
    'desktop restore',
    (s) => s.width === initial.width && s.height === initial.height,
  );
  await page.locator('#replay').click();
  const started = await changed(restored, 'start replay', (s) => s.replay === 'playing');
  await page.locator('#replay').click();
  const stopped = await changed(started, 'stop replay', (s) => s.replay === 'stopped');
  await page.locator('#replay').click();
  const replay = await changed(stopped, 'completed replay', (s) => s.replay === 'done', 60000);
  const maxError = error(native, replay.matrix);
  assert(maxError <= 1e-5, `Native/WebGPU replay mismatch: ${maxError}`);
  assert(!replay.docked, 'Trace must end before the docking snap');
  await picture('replay');
  await page.keyboard.down('ArrowLeft');
  let docked;
  try {
    docked = await changed(replay, 'docking', (s) => s.docked);
  } finally {
    await page.keyboard.up('ArrowLeft');
  }
  assert(await page.locator('#berth').isHidden(), 'Pier marker must clear when docked');
  await page.keyboard.press('r');
  await changed(
    docked,
    'reset after docking',
    (s) => !s.docked && error(s.matrix, initial.matrix) <= 1e-5,
  );
  await page.locator('#help').click();
  assert(await page.locator('#instructions').isVisible());
  await page.keyboard.press('Escape');
  await page.locator('#instructions').waitFor({ state: 'hidden' });
  const emulatedMobile = await checkMobileLayout();
  await checkMissingWebGPU();
  assert.deepEqual(errors, []);
  const report = {
    browser: browser.version(),
    softwareRequested: software,
    gpu,
    emulatedMobile,
    colors,
    portraitColors,
    initial,
    moved,
    reset,
    orbit,
    zoom,
    portrait,
    steered,
    pinched,
    restored,
    stopped,
    docked,
    replay,
    native,
    maxError,
  };
  if (output) await writeFile(join(output, 'parity.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(
    `Replay matched 16 entries. Max absolute error ${maxError}. Submitted frames ${replay.frames}.`,
  );
} catch (e) {
  console.error(
    'Host status:',
    await page
      .locator('#status')
      .textContent({ timeout: 1000 })
      .catch(() => 'unknown'),
  );
  if (errors.length) console.error('Browser errors:', errors);
  if (output)
    await page.screenshot({ path: join(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  throw e;
} finally {
  await browser.close();
}
