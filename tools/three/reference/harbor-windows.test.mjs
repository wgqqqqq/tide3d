import test from 'node:test';
import assert from 'node:assert/strict';
import { auditTrace, plans, trend, validatePlayer } from './harbor/windows-lab.mjs';

function fixture() {
  const players = ['base', 'next', 'third'];
  const files = Object.fromEntries(players.map((p, i) => [p + '/tide-view.exe', String(i).repeat(64)]));
  for (const key of ['game.js', 'mission.js', 'asset-manifest.json', 'PresentMon.exe'])
    files[key] = 'a'.repeat(64);
  const manifest = { version: 1, players, files, plans: plans(players) };
  const summary = {
    tag: 'lab-test', mode: 'quick', passed: true, timedSeconds: 65, totalSeconds: 80,
    arch: 'ARM64', gpu: 'Adreno', extent: '1920x991', start: '2027-01-01',
    os: 'Windows 11', desktop: '1920x1080', dpi: 120, driver: '32.0.157.0',
    results: manifest.plans.quick.map((job, i) => ({
      job: structuredClone(job), hash: files[job.player + '/tide-view.exe'], passed: true,
      pid: i + 1, rows: 895, known: 890, gaps: [215, 310, 185, 187],
      exitCode: 0, displayRate: 34,
      samples: [{ count: 10, filledMs: 115, black: 1, white: 0, late: 0 }],
    })),
  };
  return { manifest, summary };
}

test('quick and compare keep capture out of timed jobs', () => {
  const { quick, compare, full } = plans(['base', 'next', 'third']);
  assert.deepEqual(quick.slice(0, 2), full.slice(0, 2));
  assert.deepEqual(compare.map(x => x.kind), ['timed', 'timed', 'timed', 'picture', 'picture', 'picture']);
  assert.equal(quick[2].kind, 'picture');
  assert.equal(full.length, 13);
  for (const p of ['base', 'next']) {
    const cases = full.filter(x => x.kind === 'timed' && x.player === p);
    assert.equal(cases.reduce((n, x) => n + x.frames, 0), 4930);
    assert.equal(cases.reduce((n, x) => n + x.at.length, 0), 16);
  }
});

test('reject unknown, incomplete, aliased or empty runs', () => {
  for (const names of [[], ['x'], ['x', 'x'], ['a','b','c','d','e','f'], ['base', '../path']])
    assert.throws(() => plans(names));
  for (const change of [
    x => x.mode = 'typo', x => x.os = '', x => x.results.length = 0, x => x.results.pop(),
    x => x.passed = false, x => x.results[1].pid = 1, x => x.results[1].job.at.pop(),
    x => x.results[1].hash = '0'.repeat(64), x => x.results[0].known = 0,
    x => x.results[0].gaps[1] = NaN, x => x.results[2].samples = [],
    x => x.results[2].samples[0].late = 1, x => x.results[0].exitCode = 1,
  ]) {
    const run = fixture();
    change(run.summary);
    assert.throws(() => trend([run]));
  }
});

test('trend separates different desktop extents and excludes pictures', () => {
  const a = fixture(), b = fixture();
  b.summary.extent = '1920x974';
  const rows = trend([a, b]);
  assert.equal(rows.length, 4);
  assert.notEqual(rows[0].group, rows[2].group);
  assert.deepEqual(rows[0].maximize, [215, 185]);
  assert.deepEqual(rows[0].restore, [310, 187]);
  assert.equal(rows[0].missingDisplay, 5);
});

test('replay raw display events before accepting an archived timing', () => {
  const lines = Array.from({ length: 240 }, (_, i) => {
    const time = i * 20 + (i >= 70 ? 120 : 0) + (i >= 180 ? 80 : 0);
    return ['tide-view.exe', 77, time, i === 5 ? 'NA' : 10].join(',');
  });
  const csv = ['\uFEFFApplication,ProcessID,TimeInMs,MsUntilDisplayed', ...lines.reverse()].join('\r\n');
  const r = { job: { at: [70, 180], frames: 240 }, rows: 240, known: 239,
    pid: 77, gaps: [140, 100], displayRate: 47.28 };
  assert.deepEqual(auditTrace(csv, r), {
    intervals: 69, displayRate: 50, gapP95Ms: 20, gapsOver100Ms: 0, medianUntilDisplayedMs: 10,
  });
  // Unknown missing-row positions shorten the usable interval conservatively.
  assert.equal(auditTrace(csv, { ...r, job: { ...r.job, frames: 248 } }).intervals, 61);
  const twice = { ...r, job: { at: [14, 70, 90, 180], frames: 240 }, gaps: [40, 140, 20, 100] };
  const interior = auditTrace(csv, twice);
  assert.equal(interior.intervals, 15 + 49);
  assert.equal(interior.displayRate, 50);
  assert.equal(interior.gapsOver100Ms, 0);
  assert.throws(() => auditTrace(csv, { ...r, pid: 78 }));
  assert.throws(() => auditTrace(csv, { ...r, displayRate: 50 }));
  assert.throws(() => auditTrace(csv, { ...r, gaps: [120, 80] }));
  assert.throws(() => auditTrace(csv.replace('NA', '10'), r));
  assert.throws(() => auditTrace(csv.slice(0, csv.lastIndexOf('\r')), r));
});

test('reject x64 and ARM64 without native resize support', () => {
  const buf = Buffer.alloc(150);
  buf.write('MZ');
  buf.writeUInt32LE(80, 60);
  buf.write('PE', 80);
  buf.writeUInt16LE(0x8664, 84);
  assert.throws(() => validatePlayer(buf), /ARM64/);
  buf.writeUInt16LE(0xaa64, 84);
  assert.throws(() => validatePlayer(buf), /resize/);
  buf.write('TIDE_VIEW_RESIZE_AT', 100);
  validatePlayer(buf);
});

test('measure each policy in both orders and select a finalist for the full plan', () => {
  const names = ['current', 'mid', 'small', 'large', 'old'];
  const policies = { mid: 'ready', small: 'lean', large: 'deep' };
  const modes = plans(names, policies);
  assert.deepEqual(modes.race.map(j => j.player), [...names, ...[...names].reverse()]);
  assert.ok(modes.race.every(j => j.kind === 'timed' && j.frames === 1600 && j.at.length === 6));
  assert.deepEqual(modes.full4.map(j => j.player), modes.full.map(j => j.player === 'mid' ? 'large' : j.player));
  assert.equal(modes.manual3[0].policy, 'lean');
  assert.equal(modes.manual5[0].policy, undefined);
  assert.throws(() => plans(names, { mid: 'typo' }));
  assert.throws(() => plans(names, { unknown: 'ready' }));
  const { manifest, summary } = fixture();
  manifest.version = 2;
  manifest.policies = { base: 'ready', next: 'deep' };
  manifest.plans = plans(manifest.players, manifest.policies);
  manifest.files['next/tide-view.exe'] = manifest.files['base/tide-view.exe'];
  for (const [i, r] of summary.results.entries()) {
    r.job = structuredClone(manifest.plans.quick[i]);
    r.hash = manifest.files[r.job.player + '/tide-view.exe'];
  }
  assert.deepEqual(trend([{ manifest, summary }]).map(r => r.policy), ['ready', 'deep']);
  summary.results[1].job.policy = 'lean';
  assert.throws(() => trend([{ manifest, summary }]));
});
