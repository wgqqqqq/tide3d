// Read the live game's own checkpoint, never a benchmark or replay. This
// collector does not install applications, sign, launch, pair or stop them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discover, select, readAppFile } from '../../compare/devices.mjs';

export function validateSession(snapshot, digest, since) {
  assert.equal(snapshot.schema, 1);
  assert.equal(snapshot.gameSha256, digest, 'Installed game differs from the local bundle');
  assert(
    Number.isSafeInteger(since) && since > 0,
    'Pass a timestamp in Unix milliseconds from before launch',
  );
  assert(
    Number.isSafeInteger(snapshot.launchUnixMs) && snapshot.launchUnixMs >= since,
    'Old session or device clock mismatch',
  );
  for (const k of ['width', 'height', 'presentCalls'])
    assert(Number.isSafeInteger(snapshot[k]) && snapshot[k] > 0, k);
  for (const k of ['blurCount', 'peakTouches'])
    assert(Number.isSafeInteger(snapshot[k]) && snapshot[k] >= 0, k);
  // Older schema-1 checkpoints predate on-demand redraw.
  if ('idlePresents' in snapshot || 'animationRequests' in snapshot) {
    for (const k of ['idlePresents', 'animationRequests'])
      assert(Number.isSafeInteger(snapshot[k]) && snapshot[k] >= 0, k);
    assert.equal(snapshot.idlePresents + snapshot.animationRequests, snapshot.presentCalls);
  }
  const { firstPresentMs, firstTouchPresentMs, peakTouches, elapsedMs } = snapshot;
  assert(
    Number.isFinite(firstPresentMs) &&
      Number.isFinite(elapsedMs) &&
      firstPresentMs >= 0 &&
      firstPresentMs <= elapsedMs,
  );
  if (peakTouches)
    assert(
      Number.isFinite(firstTouchPresentMs) &&
        firstTouchPresentMs >= firstPresentMs &&
        firstTouchPresentMs <= elapsedMs,
    );
  else assert.equal(firstTouchPresentMs, null);
  assert(
    Number.isSafeInteger(snapshot.process?.rssKiB) && snapshot.process.rssKiB > 0,
    'No process memory sample',
  );
  // These are event counts. User intent, game progress and audio need separate checks.
  return { multiTouchDelivered: peakTouches >= 2, presentedAfterBlur: snapshot.blurCount > 0 };
}

function main([platform, id, bundle, since, mode, ...extra]) {
  assert(
    ['android', 'ios'].includes(platform) &&
      id &&
      bundle &&
      since &&
      [undefined, '--simulator'].includes(mode) &&
      !extra.length,
    'Expected ios|android <device-id> <local-game.js> <since-unix-ms> [--simulator]',
  );
  const target = select(discover(platform, id).targets, id, !mode);
  if (mode)
    assert(['simulator', 'emulator'].includes(target.kind), 'Expected simulator or emulator');
  const digest = createHash('sha256').update(readFileSync(bundle)).digest('hex');
  const bytes = readAppFile(target, 'game-session.json', 'dev.tide3d.game');
  assert(bytes?.length, 'Build with TIDE_GAME_SAMPLE=1 and start the interactive package');
  const snapshot = JSON.parse(bytes);
  const observations = validateSession(snapshot, digest, Number(since));
  const dir = resolve('target/mobile/sessions', platform + '-' + target.kind);
  mkdirSync(dir, { recursive: true });
  const { id: serial, ...device } = target;
  const output = join(
    dir,
    digest.slice(0, 12) + '-' + snapshot.launchUnixMs + '-' + snapshot.presentCalls + '.json',
  );
  writeFileSync(output, JSON.stringify({ device, snapshot, observations }, null, 2) + '\n');
  console.log(output);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
