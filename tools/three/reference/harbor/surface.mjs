// Operate the shipped bundle. Read only public saves, the anonymous simulator
// session and the composited screen. No injected logic, clock or action edges.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, openSync, closeSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launch } from '../../../compare/browser.mjs';
import { serve } from '../../serve.mjs';

const pkg = 'dev.tide3d.game';
const key = 'tide-harbor.v4';
const filename = 'tide-saves/slot-' + Buffer.from(key).toString('hex') + '.json';
const run = (command, ...args) =>
  execFileSync(command, args, { maxBuffer: 32 << 20, timeout: 90000 });
const simulate = (...args) => run('xcrun', 'simctl', ...args);
const here = import.meta.dirname;

async function simulator(out) {
  const id = process.env.SIM;
  const session = randomUUID();
  const root = join(out, 'runner');
  await mkdir(root, { recursive: true });
  const script = await readFile(join(here, 'Touch.swift'), 'utf8');
  await writeFile(join(root, 'Touch.swift'), script.replace('SESSION', session));
  execFileSync('ruby', [join(here, 'runner.rb')], { cwd: root });
  const log = openSync(join(out, 'xcuitest.log'), 'w');
  const test = spawn(
    'xcodebuild',
    [
      'test',
      '-project',
      'Harbor.xcodeproj',
      '-scheme',
      'HarborTouch',
      '-destination',
      'platform=iOS Simulator,id=' + id,
      '-derivedDataPath',
      'DerivedData',
      '-parallel-testing-enabled',
      'NO',
    ],
    { cwd: root, stdio: ['ignore', log, log] },
  );
  closeSync(log);
  const done = new Promise((resolve, reject) => {
    test.on('error', reject);
    test.on('exit', resolve);
  });
  const container = (name) => simulate('get_app_container', id, name, 'data').toString().trim();
  const gameFiles = join(container(pkg), 'Documents');
  let dir;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline && test.exitCode === null) {
    await delay(500);
    try {
      const candidate = join(
        container('dev.tide3d.harbor.testing.xctrunner'),
        'tmp',
        'harbor-' + session,
      );
      if (existsSync(candidate)) {
        dir = candidate;
        break;
      }
    } catch {
      /* First install is still in progress. */
    }
  }
  if (!dir) {
    test.kill();
    throw Error('XCUITest runner unavailable, see xcuitest.log');
  }
  let n = 0;
  async function send(text) {
    const command = join(dir, String(n++));
    await writeFile(command + '.tmp', text);
    await rename(command + '.tmp', command + '.json');
    const until = Date.now() + 20000;
    while (text && !existsSync(command + '.done')) {
      assert.ok(
        test.exitCode === null && Date.now() < until,
        'XCUITest gesture failed, see xcuitest.log',
      );
      await delay(40);
    }
  }
  return {
    touch: (x, y, seconds) => send(JSON.stringify({ x, y, seconds })),
    capture() {
      const file = join(root, 'display.png');
      simulate('io', id, 'screenshot', '--type=png', file);
      return readFile(file);
    },
    save: () => readFile(join(gameFiles, filename), 'utf8'),
    sample: async () => JSON.parse(await readFile(join(gameFiles, 'game-session.json'), 'utf8')),
    async close() {
      if (test.exitCode === null) await send('');
      assert.equal(await done, 0, 'XCUITest failed, see xcuitest.log');
    },
  };
}

function emulator() {
  const sdk =
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    join(homedir(), 'Library/Android/sdk');
  const adb = (...args) =>
    run(join(sdk, 'platform-tools/adb'), '-s', process.env.ANDROID_SERIAL, ...args);
  const read = (file) => adb('exec-out', 'run-as', pkg, 'cat', 'files/' + file).toString();
  const sample = () => JSON.parse(read('game-session.json'));
  const { width, height } = sample();
  return {
    touch(u, v, seconds) {
      const point = [String(Math.round(u * width)), String(Math.round(v * height))];
      if (seconds)
        adb('shell', 'input', 'swipe', ...point, ...point, String(Math.round(seconds * 1000)));
      else adb('shell', 'input', 'tap', ...point);
    },
    capture: () => adb('exec-out', 'screencap', '-p'),
    save: () => read(filename),
    sample,
    close() {},
  };
}

async function browser(root) {
  const server = await serve(root);
  const chrome = await launch();
  const errors = [];
  try {
    const page = await chrome.newPage({ viewport: { width: 960, height: 600 }, hasTouch: true });
    const cdp = await page.context().newCDPSession(page);
    const audio = { buffers: 0, running: false };
    await cdp.send('WebAudio.enable');
    cdp.on('WebAudio.audioNodeCreated', ({ node }) => {
      if (node.nodeType === 'AudioBufferSource') audio.buffers++;
    });
    cdp.on('WebAudio.contextChanged', ({ context }) => {
      if (context.contextState === 'running') audio.running = true;
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || /validation error|device lost/i.test(msg.text()))
        errors.push(msg.text());
    });
    await page.addInitScript(() => {
      globalThis.contacts = { keys: 0, touches: 0 };
      addEventListener('keydown', () => contacts.keys++);
      addEventListener('pointerdown', (e) => {
        if (e.isTrusted && e.pointerType === 'touch') contacts.touches++;
      });
    });
    await page.goto(server.url);
    await page.locator('canvas').waitFor();
    await delay(1200);
    const rect = await page.locator('canvas').boundingBox();
    return {
      async touch(u, v, seconds) {
        const x = rect.x + u * rect.width,
          y = rect.y + v * rect.height;
        if (!seconds) return page.touchscreen.tap(x, y);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await delay(seconds * 1000);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      },
      capture: () => page.screenshot({ clip: rect }),
      save: () => page.evaluate((name) => localStorage.getItem(name), key),
      sample: async () => ({ ...(await page.evaluate(() => globalThis.contacts)), audio }),
      async close() {
        await chrome.close();
        server.close();
        assert.deepEqual(errors, []);
      },
    };
  } catch (err) {
    await chrome.close();
    server.close();
    throw err;
  }
}

export async function openSurface(host, out) {
  assert.ok(['web', 'ios', 'android'].includes(host), 'Expected web, ios or android');
  if (host === 'ios') assert.ok(process.env.SIM, 'Set SIM to an iOS Simulator UDID');
  if (host === 'android') assert.match(process.env.ANDROID_SERIAL || '', /^emulator-\d+$/);
  if (process.platform === 'darwin')
    process.env.DEVELOPER_DIR ||= '/Applications/Xcode.app/Contents/Developer';
  process.env.TIDE_GAME_SAMPLE = '1';
  const log = execFileSync(
    process.execPath,
    [
      'tools/three/native/game.mjs',
      host === 'web' ? 'build' : 'play',
      'examples/tide-harbor/main.ts',
      '--platform',
      host,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await writeFile(join(out, 'launch.log'), log);
  const path = log.split('\n').find((line) => line.endsWith('/game.js'));
  const sha = createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
  const surface =
    host === 'web'
      ? await browser(dirname(path))
      : host === 'ios'
        ? await simulator(out)
        : emulator();
  return { sha, ...surface };
}
