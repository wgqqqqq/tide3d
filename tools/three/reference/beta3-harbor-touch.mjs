// The same coordinate script operates the published app on all three hosts.
// It uses actual HUD saves as observations and both terminal cards as pixel oracles.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSurface } from './harbor/surface.mjs';
import { decodePngRgb } from './harbor/pixels.mjs';
import { bundleGame } from '../native/game-bundle.mjs';

const host = process.argv[2] ?? 'web';
const root = resolve(process.argv[3] ?? 'target/beta-3/touch');
if (host === 'check') {
  const { buildId } = await bundleGame('examples/tide-harbor/main.ts');
  const rows = [];
  for (const platform of ['ios', 'android', 'web']) {
    const data = JSON.parse(await readFile(join(root, platform, 'report.json'), 'utf8'));
    assert.equal(data.host, platform);
    assert.equal(data.sha256, buildId, 'stale touch report for ' + platform);
    assert.equal(data.passed, true);
    assert.deepEqual([data.cards.win.result, data.cards.loss.result], ['won', 'lost']);
    const picked = Object.values(data.saves).find(
      (s) => s.pickCount && s.selectedKey !== 'oil-001',
    );
    assert.ok(picked);
    rows.push({
      platform,
      width: data.width,
      height: data.height,
      touches: data.events.length,
      truck: picked.selectedKey,
      strike: data.saves.defended.lastStrikeTick,
      ready: data.saves.ready.tick,
    });
  }
  console.table(rows);
  console.log('Verified all three touch reports for', buildId);
  process.exit(0);
}
const out = resolve(root, host);
await mkdir(out, { recursive: true });
const surface = await openSurface(host, out);
const report = { host, sha256: surface.sha, events: [], saves: {}, cards: {} };

async function capture(name) {
  const bytes = await surface.capture();
  await writeFile(join(out, name + '.png'), bytes);
  const shot = decodePngRgb(bytes);
  if (report.width) assert.deepEqual([shot.width, shot.height], [report.width, report.height]);
  return shot;
}

function card({ width, height, bpp, pixels }) {
  // The restart button has a wide solid fill and the title uses the same
  // color. Check both, with a separate margin for each orientation.
  const result = {};
  for (const [key, rgb] of Object.entries({ won: [122, 245, 217], lost: [255, 129, 103] })) {
    const check = (y1, y2) => {
      let hits = 0,
        total = 0;
      for (
        let y = Math.round(height / 2 + (y1 * width) / 1280);
        y < height / 2 + (y2 * width) / 1280;
        y += 2
      ) {
        for (let x = Math.round(width * 0.39); x < width * 0.61; x += 2) {
          total++;
          if (rgb.every((v, i) => Math.abs(pixels[(y * width + x) * bpp + i] - v) < 12)) hits++;
        }
      }
      return hits / total;
    };
    result[key] = [check(-76, -26), check(20, 72)];
  }
  const states = Object.entries(result).filter(
    ([, [headline, button]]) => headline > 0.1 && button > 0.6,
  );
  return { result: states.length === 1 ? states[0][0] : 'guard', coverage: result };
}

async function exercise() {
  const start = await capture('start');
  const { width, height } = start;
  report.width = width;
  report.height = height;
  assert.ok(width > height);
  const aspect = width / height;
  const left = 0.15 / aspect,
    right = 1 - left,
    top = 0.038,
    bottom = 1 - 0.072;
  const buttons = {
    scan: [left + 78 / 1280, top + (153 * aspect) / 1280],
    track: [left + 248 / 1280, top + (153 * aspect) / 1280],
    oil: [left + 418 / 1280, top + (153 * aspect) / 1280],
    save: [right - 186 / 1280, top + (39 * aspect) / 1280],
    reset: [right - 61 / 1280, top + (39 * aspect) / 1280],
    east: [left + 190 / 1280, bottom - (114 * aspect) / 1280],
    west: [left + 38 / 1280, bottom - (114 * aspect) / 1280],
    detour: [right - 355 / 1280, bottom - (127 * aspect) / 1280],
    bridge: [right - 213 / 1280, bottom - (127 * aspect) / 1280],
    lock: [right - 71 / 1280, bottom - (127 * aspect) / 1280],
    strike: [right - 320 / 1280, bottom - (46 * aspect) / 1280],
    light: [right - 106 / 1280, bottom - (46 * aspect) / 1280],
    again: [0.5, 0.5 + (50 * aspect) / 1280],
  };
  const tap = async (name, seconds = 0, [x, y] = buttons[name]) => {
    report.events.push({ name, x, y, seconds });
    await surface.touch(x, y, seconds);
    await delay(140);
  };
  let previous;
  async function observe(name) {
    await tap('save');
    let text;
    const deadline = Date.now() + 4500;
    do {
      text = await surface.save();
      if (text && text !== previous && text.startsWith('{') && JSON.parse(text).levels) break;
      await delay(100);
    } while (Date.now() < deadline);
    assert.notEqual(text, previous, 'SAVE produced no new checkpoint at ' + name);
    previous = text;
    const saved = JSON.parse(text).levels.harbor.tideHarbor;
    const { tick, closed } = JSON.parse(saved.systems.vehicles);
    const { plan, records, stock } = JSON.parse(saved.systems.cargo);
    const { sites, orders } = JSON.parse(plan);
    const east = sites.findIndex((site) => site.id === 'east-lighthouse');
    const oil = orders.find((order) => order.carrier === 'oil-001');
    assert.ok(east >= 0 && oil?.to === sites[east].id);
    const receipt = records.find((record) => record.order === oil.id);
    const state = { tick, ...saved.state, closed, oil: stock[east], signed: receipt.arrived };
    report.saves[name] = state;
    console.log(
      host,
      name,
      state.tick,
      state.x,
      state.selectedKey,
      'HP',
      state.hp,
      'repelled',
      state.repelled,
      'oil',
      state.oil,
    );
    return state;
  }

  // A real 3D scene tap, before any SCAN. Aim along the boulevard just
  // ahead of the refinery. Try a few adjacent points as trucks move.
  await tap(card(start).result === 'guard' ? 'reset' : 'again');
  await delay(1100);
  const initial = await observe('initial');
  assert.equal(initial.x, -1280);
  assert.equal(initial.hp, 3);
  assert.equal(initial.pickCount, 0);
  let picked;
  const targets = [
    [0.16, 0.704],
    [0.02, 0.48],
    [0.22, 0.66],
    [-0.02, 0.54],
    [0.12, 0.66],
    [0.28, 0.66],
    [0.37, 0.66],
    [0.02, 0.38],
    [-0.02, 0.44],
    [0.13, 0.704],
  ];
  const actionsX = right - 426 / 1280;
  const actionsY = bottom - (162 * aspect) / 1280;
  for (const [i, [dx, y]] of targets.entries()) {
    const x = 0.5 + dx / aspect;
    if (x >= actionsX - 0.01 && y >= actionsY - 0.01) continue;
    await tap('truck', 0, [x, y]);
    picked = await observe('truck' + i);
    assert.equal(picked.closed, null, 'truck tap hit a barrier action');
    if (picked.pickCount && picked.selectedKey !== 'oil-001') break;
  }
  assert.ok(
    picked.pickCount > 0 && picked.selectedKey !== 'oil-001',
    'No vehicle under scene touches',
  );
  await capture('picked');
  await tap('track');
  await tap('bridge');
  await tap('lock');
  const gates = await observe('gates');
  assert.deepEqual([gates.bridgeClosed, gates.allBlocked, gates.tracking], [true, true, true]);
  assert.equal(gates.selectedKey, picked.selectedKey);
  assert.equal(gates.pickCount, picked.pickCount);
  assert.deepEqual(gates.closed, [1, 5, 9, 13, 17]);
  await capture('gates');
  await tap('lock');
  await tap('bridge');
  await tap('track');
  await tap('scan');
  await tap('oil');
  const unlocked = await observe('unlocked');
  assert.ok(unlocked.pickCount > gates.pickCount);
  assert.equal(unlocked.selectedKey, 'oil-001');
  assert.ok(!unlocked.tracking && !unlocked.bridgeClosed && !unlocked.allBlocked);
  assert.equal(unlocked.closed, null);
  // A long series of real gestures can take longer than the outward
  // journey. Start a new shift while the tanker has future lanes to close.
  await tap('reset');
  await delay(1150);
  await tap('detour');
  const detour = await observe('detour');
  assert.equal(detour.selectedKey, 'oil-001');
  assert.equal(detour.pickCount, 0);
  assert.equal(detour.oil, 0);
  assert.ok(detour.diversionEdge >= 0);
  assert.equal(detour.closed, detour.diversionEdge);
  await capture('detour');
  await tap('reset');
  await delay(1350);
  await tap('east', 1.52);
  let center = await observe('center');
  if (Math.abs(center.x) > 130) {
    await tap(center.x > 0 ? 'west' : 'east', Math.abs(center.x) / 840);
    center = await observe('adjusted');
  }
  assert.ok(Math.abs(center.x) <= 160, 'Keeper did not reach the crossing');
  assert.equal(center.pickCount, 0);
  assert.equal(center.closed, null);
  await delay(Math.max(0, ((574 - center.tick) * 1000) / 60));
  await capture('raid');
  await tap('strike');
  const defended = await observe('defended');
  assert.equal(defended.repelled, 1);
  assert.equal(defended.hp, 3);
  assert.ok(defended.lastStrikeTick >= 540 && defended.lastStrikeTick <= 899);
  await tap('east', 2.2);
  await tap('light');
  const early = await observe('too-early');
  assert.ok(Math.abs(early.x - 1280) <= 220);
  assert.equal(early.ignited, 0);
  assert.equal(early.oil, 0);
  await delay(Math.max(0, ((1330 - early.tick) * 1000) / 60));
  let ready = await observe('ready');
  for (let i = 0; i < 6 && !ready.oil; i++) {
    await delay(1300);
    ready = await observe('check-oil' + i);
  }
  assert.equal(ready.oil, 1);
  assert.equal(ready.signed, true);
  assert.equal(ready.repelled, 1);
  await capture('oil');
  await tap('light');
  await delay(500);
  report.cards.win = card(await capture('win'));
  assert.equal(report.cards.win.result, 'won');
  await tap('again');
  await delay(1100);
  const fresh = await observe('restarted');
  assert.equal(fresh.x, -1280);
  assert.equal(fresh.hp, 3);
  assert.equal(fresh.repelled, 0);
  assert.equal(fresh.oil, 0);
  await delay(Math.max(0, ((2740 - fresh.tick) * 1000) / 60));
  for (let i = 0; i < 10; i++) {
    report.cards.loss = card(await capture('loss'));
    if (report.cards.loss.result === 'lost') break;
    await delay(1800);
  }
  assert.equal(report.cards.loss.result, 'lost');
  report.session = await surface.sample();
  if (host === 'web') {
    assert.equal(report.session.keys, 0);
    assert.ok(
      report.session.audio.running && report.session.audio.buffers >= 7,
      'expected three alarms, one repel, two arrivals and one ignition',
    );
    assert.equal(report.session.touches, report.events.length);
  } else {
    assert.equal(report.session.gameSha256, surface.sha);
    assert.ok(report.session.firstTouchPresentMs > 0 && report.session.peakTouches > 0);
    assert.deepEqual([report.session.width, report.session.height], [width, height]);
  }
}
try {
  await exercise();
  report.passed = true;
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await surface.close();
}
console.log(host, 'touch-only win and loss passed', surface.sha);
