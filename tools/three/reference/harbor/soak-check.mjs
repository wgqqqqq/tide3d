// Rebuild a pair of reports from the recording files. Never infer a screen
// rate from a submission rate, even if both hosts meet the proxy thresholds.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { analyze } from './soak-report.mjs';
import { presentation, displayFailure } from './display.mjs';

// Arm the read-only collector before the user starts the packaged game.
// A session file persists after exit. Its contents may also be updated
// frequently by a previous process, so only a new launch can start a run.
export async function waitForLaunch(read, since, ready, now = Date.now, pause = delay) {
  function readIfPresent() {
    try {
      return read();
    } catch {
      // devicectl reports a missing session file as a failed copy on first boot.
      return null;
    }
  }
  const previous = readIfPresent()?.launchUnixMs;
  const deadline = now() + 120000;
  ready();
  while (now() < deadline) {
    await pause(350);
    const session = readIfPresent();
    if (session?.launchUnixMs >= since && session.launchUnixMs !== previous) return session;
  }
  throw Error('No new readable game session. Check app access, launch time and device clock.');
}

export async function checkRecording(platform, virtual, digest, read) {
  const { displayError, ...recorded } = await read('report');
  const { device, startUnixMs } = recorded;
  assert.equal(device.platform, platform);
  const minutes = [];
  for (let i = 1; i <= 20; i++) minutes.push(await read('game-minute-' + i));
  const recomputed = analyze({
    device,
    minutes,
    digest,
    virtual,
    since: startUnixMs,
    progress: await read('progress'),
    external: await read('external'),
  });
  if (platform === 'android' || minutes[0].timeline.displaySource === 'MTLDrawable') {
    const fromDisplay = (trace) => presentation(device, minutes.at(-1), trace);
    if (displayError === undefined) {
      recomputed.displayTiming = fromDisplay(await read('display'));
    } else {
      const partial = await read('display-partial');
      assert.equal(partial.launchUnixMs, startUnixMs);
      assert.equal(partial.source, platform === 'ios' ? 'MTLDrawable' : 'SurfaceFlinger');
      assert.equal(typeof displayError, 'string');
      assert.throws(
        () => fromDisplay(partial),
        (error) => displayFailure(error) === displayError,
        'Expected an incomplete trace',
      );
    }
  } else assert.equal(displayError, undefined);
  assert.deepEqual(recomputed, recorded, 'Report differs from raw recording on ' + platform);
  return recomputed;
}

export async function checkPair(paths, virtual, digest) {
  const rows = [];
  for (const [i, platform] of ['ios', 'android'].entries()) {
    const data = await checkRecording(platform, virtual, digest, async (name) =>
      JSON.parse(await readFile(join(paths[i], name + '.json'), 'utf8')),
    );
    const { present, displayTiming: screen } = data;
    rows.push({
      platform,
      kind: data.device.kind,
      rounds: data.world.observedRounds,
      worldHz: +data.world.wallHz.toFixed(2),
      submissionsPerSec: +present.callsPerSecond.toFixed(2),
      displayPerSec: screen ? +screen.callsPerSecond.toFixed(2) : null,
      displayP95: screen?.p95 ?? null,
      mediumDisplay: screen ? Object.values(screen.medium).every(Boolean) : null,
    });
  }
  console.table(rows);
  if (!virtual) {
    assert.ok(
      rows.every((row) => row.displayPerSec !== null),
      'Physical pair incomplete. Both phones need twenty minutes of presentation timestamps.',
    );
  }
  console.log('Verified', virtual ? 'virtual' : 'physical', 'host recordings for', digest);
}
