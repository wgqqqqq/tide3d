import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundleGame } from './game-bundle.mjs';

test('JS and TS starters build the same game without an automation driver', async (t) => {
  await mkdir('target', { recursive: true });
  const root = await mkdtemp(resolve('target', 'game test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ids = new Set();
  for (const lang of ['js', 'ts']) {
    const dir = join(root, lang);
    const create = () =>
      execFileSync(process.execPath, [join(import.meta.dirname, 'new.mjs'), dir, lang], {
        stdio: 'pipe',
      });
    create();
    const file = join(dir, 'main.' + lang);
    const { bundle, buildId, license } = await bundleGame(file);
    ids.add(buildId);
    assert.ok(license.length > 0);
    assert.doesNotMatch(bundle.toString(), /__tideAgent\s*=\s*(?:true|!0)/);
    await writeFile(file, 'import "./backend.js";');
    await writeFile(join(dir, 'backend.js'), 'globalThis.userCode = "custom-local-backend";');
    assert.match((await bundleGame(file)).bundle.toString(), /custom-local-backend/);
    assert.throws(create);
    assert.equal(await readFile(file, 'utf8'), 'import "./backend.js";');
  }
  assert.equal(ids.size, 1);
});
