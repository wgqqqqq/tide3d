// A single manifest controls both the on-device runner and the offline audit.
import assert from 'node:assert/strict';

const normal = [96, 330, 420, 810];
const mission = [...normal, 1010, 1450];

export function plans(names, policies) {
  assert.ok(names.length >= 2 && names.length <= 5, 'Supply 2 to 5 players');
  assert.equal(new Set(names).size, names.length, 'Repeated player');
  for (const name of names)
    assert.match(name, /^[a-z][a-z0-9-]{0,14}$/, 'Invalid player name');

  const [a, b] = names;
  const game = (player, at = normal, frames = 900, kind = 'timed') =>
    ({ player, kind, frames, at });
  const picture = (player) => game(player, [70, 180], 240, 'picture');
  const replay = (player, kind) => game(player, mission, 1600, kind);
  const modes = {
    quick: [game(a), game(b), picture(b)],
    compare: [...names.map((name) => game(name)), ...names.map(picture)],
    full: [
      game(a), game(b),
      game(b, [100, 410], 510), game(a, [100, 410], 510),
      game(a, [90, 410], 510), game(b, [90, 410], 510),
      game(b, [104, 410], 510), game(a, [104, 410], 510),
      replay(a), game(b, []), replay(b), game(a, []), replay(b, 'picture'),
    ],
    manual: [game(b, [], 1800, 'manual')],
  };
  if (policies) {
    assert.ok(Object.keys(policies).length);
    for (const [player, policy] of Object.entries(policies)) {
      assert.ok(names.includes(player) && ['lean', 'ready', 'deep'].includes(policy));
    }
    // Run in reverse as well so the same player isn't consistently colder.
    modes.race = [...names, ...[...names].reverse()].map(p => replay(p, 'timed'));
    for (const [i, player] of names.entries()) {
      if (i < 2) continue;
      const pair = plans([a, player]);
      for (const mode of ['full', 'manual']) modes[mode + (i + 1)] = pair[mode];
    }
    for (const jobs of Object.values(modes))
      for (const job of jobs)
        if (Object.hasOwn(policies, job.player)) job.policy = policies[job.player];
  }
  return modes;
}

export function validatePlayer(data) {
  assert.equal(data.toString('ascii', 0, 2), 'MZ', 'Expected PE executable');
  const offset = data.readUInt32LE(60);
  assert.equal(data.readUInt32LE(offset), 0x4550);
  assert.equal(data.readUInt16LE(offset + 4), 0xaa64, 'Expected ARM64');
  assert.ok(data.includes('TIDE_VIEW_RESIZE_AT'), 'Missing resize probe');
}

// Independently replay the fixed PresentMon console format used by run.ps1.
// There are no quoted fields in this capture (no paths or window titles).
export function auditTrace(csv, result) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const fields = header.split(',');
  const indexes = ['Application', 'ProcessID', 'TimeInMs', 'MsUntilDisplayed'].map(name => {
    const index = fields.indexOf(name);
    assert.ok(index >= 0 && fields.lastIndexOf(name) === index, 'Invalid trace column ' + name);
    return index;
  });
  assert.equal(lines.length, result.rows, 'Trace length differs from summary');
  const rows = lines.map(line => {
    const cells = line.split(',');
    assert.equal(cells.length, fields.length, 'Invalid trace row');
    const [app, pid, start, delay] = indexes.map(i => cells[i]);
    assert.equal(app, 'tide-view.exe');
    assert.equal(pid, String(result.pid), 'Wrong player PID');
    const time = Number(start);
    assert.ok(start.trim() && Number.isFinite(time) && time >= 0);
    if (delay === 'NA') return { time };
    const stamp = time + Number(delay);
    assert.ok(delay.trim() && Number(delay) >= 0 && Number.isFinite(stamp));
    return { time, stamp };
  }).sort((a, b) => a.time - b.time);
  assert.equal(rows.filter(row => row.stamp !== undefined).length, result.known);
  function events(start, end) {
    const stamps = rows.slice(start, end).map(r => r.stamp).filter(Number.isFinite);
    const sorted = [...new Set(stamps)].sort((a, b) => a - b);
    assert.ok(sorted.length > 1, 'Missing display intervals');
    return sorted;
  }
  const warm = events(60, -5);
  const rate = 1000 * (warm.length - 1) / (warm.at(-1) - warm[0]);
  assert.ok(Math.abs(rate - result.displayRate) <= 0.005001, 'Display rate differs from trace');
  const missing = result.job.frames - rows.length;
  result.job.at.forEach((at, i) => {
    assert.ok(at - missing >= 14 && at + 14 <= rows.length);
    const times = events(at - missing - 14, at + 14);
    const gap = Math.max(...times.slice(1).map((t, j) => t - times[j]));
    assert.ok(Math.abs(gap - result.gaps[i]) <= 0.000501, 'Display gap differs from trace');
  });
  // A missing row can shift both boundaries earlier. Keep only the interior
  // common to all possible alignments, plus 20 frames of settling on each
  // side. Never create a synthetic gap across two different maximizations.
  const intervals = [], delays = [];
  const { at } = result.job;
  for (let i = 0; i < at.length; i += 2) {
    const start = at[i] + 20;
    const end = at[i + 1] - 20 - missing;
    if (end <= start + 1) return null;
    const part = rows.slice(start, end).filter(r => r.stamp !== undefined);
    const stamps = [...new Set(part.map(r => r.stamp))].sort((a, b) => a - b);
    if (stamps.length < 2) return null;
    delays.push(...part.map(r => r.stamp - r.time));
    intervals.push(...stamps.slice(1).map((t, j) => t - stamps[j]));
  }
  if (!intervals.length) return null;
  const round = n => Number(n.toFixed(3));
  intervals.sort((a, b) => a - b);
  delays.sort((a, b) => a - b);
  const mid = Math.floor(delays.length / 2);
  return {
    intervals: intervals.length,
    displayRate: round(1000 * intervals.length / intervals.reduce((a, b) => a + b)),
    gapP95Ms: round(intervals[Math.ceil(intervals.length * 0.95) - 1]),
    gapsOver100Ms: intervals.filter(ms => ms > 100).length,
    medianUntilDisplayedMs: round((delays[mid] + delays[Math.floor((delays.length - 1) / 2)]) / 2),
  };
}

export function audit(manifest, summary) {
  assert.equal(manifest.version, manifest.policies ? 2 : 1);
  assert.deepEqual(manifest.plans, plans(manifest.players, manifest.policies));
  assert.ok(Object.hasOwn(manifest.plans, summary.mode), 'Unknown mode');
  const jobs = manifest.plans[summary.mode];
  assert.equal(summary.passed, true, 'Run failed');
  assert.equal(summary.results.length, jobs.length);
  assert.ok(summary.totalSeconds >= summary.timedSeconds && summary.timedSeconds > 0);
  assert.equal(summary.arch, 'ARM64');
  assert.match(summary.gpu, /Adreno/);
  assert.equal(summary.desktop, '1920x1080');
  assert.ok(summary.os && summary.dpi > 0 && summary.driver && Number.isFinite(Date.parse(summary.start)));
  if (jobs[0].kind !== 'manual') assert.match(summary.extent, /^1920x(9[4-9]\d|10[0-2]\d)$/);
  const hashes = manifest.players.map(p => manifest.files[p + '/tide-view.exe'] + '/' +
    (manifest.policies?.[p] ?? 'ready'));
  assert.equal(new Set(hashes).size, hashes.length);
  for (const key of ['game.js', 'mission.js', 'asset-manifest.json', 'PresentMon.exe'])
    assert.match(manifest.files[key], /^[a-f0-9]{64}$/);
  const ids = new Set();
  for (const [i, job] of jobs.entries()) {
    const r = summary.results[i];
    assert.deepEqual(r.job, job);
    assert.equal(r.passed, true);
    assert.equal(r.exitCode, 0);
    assert.ok(Number.isSafeInteger(r.pid) && r.pid > 0 && !ids.has(r.pid));
    ids.add(r.pid);
    assert.equal(r.hash, manifest.files[job.player + '/tide-view.exe']);
    assert.match(r.hash, /^[a-f0-9]{64}$/);
    if (job.kind === 'picture') {
      assert.equal(r.samples.length, job.at.length / 2);
      for (const s of r.samples)
        assert.ok(s.count >= 2 && s.filledMs >= 0 && s.white === 0 && s.late === 0);
    } else if (job.kind === 'timed') {
      assert.equal(r.gaps.length, job.at.length);
      for (const gap of r.gaps) assert.ok(Number.isFinite(gap) && gap > 0);
      assert.ok(r.rows > job.frames * 0.92 && r.rows <= job.frames);
      assert.ok(r.known >= r.rows * 0.95 && r.known <= r.rows);
      assert.ok(Number.isFinite(r.displayRate) && r.displayRate > 0);
    }
  }
}

// Keep different desktop modes, workloads and drivers out of the same trend.
export function trend(runs) {
  return runs.flatMap(({ manifest, summary }) => {
    audit(manifest, summary);
    const key = [summary.os, summary.gpu, summary.driver, summary.desktop, summary.dpi,
      summary.extent, manifest.files['game.js'], manifest.files['mission.js'],
      manifest.files['asset-manifest.json'], manifest.files['PresentMon.exe']];
    return summary.results.filter(r => r.job.kind === 'timed' && r.job.at.length).map(r => ({
      run: summary.tag, time: summary.start, job: r.name, player: r.job.player, hash: r.hash,
      policy: r.job.policy,
      group: [...key, r.job.frames, ...r.job.at].join('/'),
      maximize: r.gaps.filter((_, i) => i % 2 === 0),
      restore: r.gaps.filter((_, i) => i % 2 === 1),
      displayRate: r.displayRate, missingRows: r.job.frames - r.rows,
      missingDisplay: r.rows - r.known, peakMiB: r.peakMiB,
    }));
  }).sort((a, b) => a.time.localeCompare(b.time));
}
