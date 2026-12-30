import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { bundleGame } from './game-bundle.mjs';

async function fixture(t) {
  await mkdir('target', { recursive: true });
  const dir = await mkdtemp('target/texture-loader-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'main.ts');
  await writeFile(join(dir, 'asset.png'), Uint8Array.of(0, 2, 3, 4));
  await writeFile(entry, `
    import { AssetStream, loadTexture, textureDecodeStats } from '@tide3d/engine';
    import { DataTexture, SRGBColorSpace } from '@tide3d/three';
    import bytes from './asset.png';
    Object.assign(globalThis, { AssetStream, DataTexture, SRGBColorSpace, bytes, loadTexture, textureDecodeStats });
  `);
  const { bundle } = await bundleGame(entry);
  const jobs = [];
  const context = {
    __tideHost: {
      native: true,
      decodeTexture(bytes, cancelled) {
        const job = { ...Promise.withResolvers(), bytes: Array.from(bytes), cancelled };
        job.done = () => job.resolve({ width: 1, height: 1, data: bytes.slice(), decodeMs: 7 });
        jobs.push(job);
        return job.promise;
      },
    },
  };
  runInNewContext(bundle.toString(), context);
  return { ...context, jobs };
}

function request() {
  return {
    cancelled: false,
    onCancel(fn) { this.abort = fn; },
    cancel() { this.cancelled = true; this.abort(); },
  };
}

test('two slots, source snapshots, cancellation, failure and fresh retry', async (t) => {
  const { DataTexture, SRGBColorSpace, bytes, jobs, loadTexture, textureDecodeStats } = await fixture(t);
  await assert.rejects(loadTexture('missing'), /encoded image/);
  await assert.rejects(loadTexture(bytes.slice(0, 0)), /1 byte/);
  await assert.rejects(loadTexture(bytes, { cancelled: true }), { name: 'AbortError' });
  const active = request(), queued = request();
  const first = assert.rejects(loadTexture(bytes, active), { name: 'AbortError' });
  const second = assert.rejects(loadTexture(bytes.buffer), /corrupt/);
  const third = assert.rejects(loadTexture(bytes, queued), { name: 'AbortError' });
  const fourth = loadTexture(bytes.subarray(1));
  bytes.fill(9);
  active.cancel();
  queued.cancel();
  await third;
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].cancelled(), true);
  assert.equal(textureDecodeStats().queued, 1);
  assert.equal(textureDecodeStats().pendingBytes, 11);
  jobs[0].done();
  await first;
  assert.deepEqual(jobs[2].bytes, [2, 3, 4]);
  jobs[1].reject(Error('corrupt'));
  await second;
  const retry = loadTexture(bytes);
  jobs[2].done();
  jobs[3].done();
  for (const texture of await Promise.all([fourth, retry])) {
    assert.ok(texture instanceof DataTexture);
    assert.equal(texture.colorSpace, SRGBColorSpace);
    assert.equal(texture.flipY, true);
    texture.dispose();
  }
  const stats = textureDecodeStats();
  assert.equal(stats.cancelled, 3);
  assert.equal(stats.failed, 1);
  assert.equal(stats.completed, 2);
  assert.equal(stats.peak, 2);
  assert.equal(stats.running + stats.queued + stats.pendingBytes, 0);
});

test('AssetStream deduplicates requests and releases textures even after close', async (t) => {
  const { AssetStream, bytes, jobs, loadTexture } = await fixture(t);
  const bank = new AssetStream({ budgetBytes: 0 });
  let drops = 0;
  const ref = bank.define('stone', async () => {
    const texture = await loadTexture(bytes);
    texture.addEventListener('dispose', () => drops++);
    return texture;
  }, { bytes: 4 });
  const leases = Promise.all([ref.acquire(), ref.acquire()]);
  await Promise.resolve();
  assert.equal(jobs.length, 1);
  jobs[0].done();
  const [a, b] = await leases;
  assert.equal(a.value, b.value);
  a.dispose();
  assert.equal(drops, 0);
  b.dispose();
  assert.equal(drops, 1);
  const late = assert.rejects(ref.acquire(), /closed/);
  await Promise.resolve();
  bank.dispose();
  jobs[1].done();
  await late;
  assert.equal(drops, 2);
  assert.equal(bank.stats.bytes, 0);
});

test('queue pressure, repeated abort and a rejected registration leave no reservations', async (t) => {
  const { bytes, jobs, loadTexture, textureDecodeStats } = await fixture(t);
  const active = [loadTexture(bytes), loadTexture(bytes)];
  await assert.rejects(loadTexture(bytes, { onCancel() { throw Error('already registered'); } }),
    /already registered/);
  const waiting = Array.from({ length: 64 }, request);
  const rejected = waiting.map((r) => assert.rejects(loadTexture(bytes, r), { name: 'AbortError' }));
  await assert.rejects(loadTexture(bytes), /queue full/);
  assert.equal(textureDecodeStats().queued, 64);
  for (const r of waiting) {
    r.cancel();
    r.cancel();
  }
  await Promise.all(rejected);
  assert.equal(textureDecodeStats().cancelled, 64);
  assert.equal(textureDecodeStats().pendingBytes, 2 * bytes.length);
  assert.equal(jobs.length, 2);
  jobs.forEach((job) => job.done());
  (await Promise.all(active)).forEach((texture) => texture.dispose());
  assert.equal(textureDecodeStats().pendingBytes, 0);
});
