import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { threeSource } from './upstream.mjs';
import lock from './three.lock.json' with { type: 'json' };

const notice = Buffer.from(
  (await readFile(new URL('../../compare/THREE-LICENSE.txt', import.meta.url), 'utf8')).replaceAll(
    '\r\n',
    '\n',
  ),
);
async function temp(t) {
  const cache = await mkdtemp(join(tmpdir(), 'three source-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  return { cache, checkout: null, offline: false };
}

test('concurrent cold readers publish only checked bytes and offline reads recheck the cache', async (t) => {
  const config = await temp(t);
  const read = threeSource({ ...config, fetchFile: async () => notice });
  const offline = threeSource({ ...config, offline: true, fetchFile: assert.fail });
  await assert.rejects(offline('LICENSE'), /Missing offline.*THREE_DIR/);
  const copies = await Promise.all([read('LICENSE'), read('LICENSE')]);
  assert.deepEqual(copies, [notice, notice]);
  assert.deepEqual(await offline('LICENSE'), notice);
  await writeFile(join(config.cache, 'LICENSE'), 'tampered');
  await assert.rejects(offline('LICENSE'), /SHA-256 mismatch/);
});

test('unlisted inputs never fetch, damaged downloads never reach the cache', async (t) => {
  const config = await temp(t);
  const read = threeSource({
    ...config,
    fetchFile: async (file) => {
      assert.equal(file, 'LICENSE');
      return Buffer.from('unexpected response');
    },
  });
  await assert.rejects(read('../LICENSE'), /Unpinned/);
  await assert.rejects(read('toString'), /Unpinned/);
  await assert.rejects(read('LICENSE'), /SHA-256 mismatch/);
  await assert.rejects(readFile(join(config.cache, 'LICENSE')), { code: 'ENOENT' });
});

test('an explicit checkout never silently falls back to the network or cache', async (t) => {
  const config = await temp(t);
  await writeFile(join(config.cache, 'LICENSE'), notice);
  const read = threeSource({
    ...config,
    checkout: join(config.cache, 'absent'),
    fetchFile: assert.fail,
  });
  await assert.rejects(read('LICENSE'), /THREE_DIR.*pinned commit/);
});

test(
  'the locked inputs agree with the pinned local checkout when available',
  {
    skip: !process.env.THREE_DIR && !existsSync('../three.js/.git'),
  },
  async () => {
    const read = threeSource();
    for (const path of Object.keys(lock.sha256)) await read(path);
  },
);

test('invalid starter options fail before any installation or GPU work', () => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'first-frame.mjs'), '--host', 'no-host', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.error.code, 'TIDE_STARTER');
  assert.match(report.error.message, /macos\|web/);
  assert.equal(result.stderr, '');
});
