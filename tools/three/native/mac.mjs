// Check bundle hashes on both sides of the native run before labelling the captures.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(process.env.TIDE_JS_OUT || 'target/three-native');
const executable = process.env.TIDE_JS_BIN || 'target/release/tide-js';
const { cases } = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
const args = process.argv.slice(2);
const selected = cases.filter((c) => !args.length || args.includes(c.name));
assert(selected.length && args.every((n) => selected.some((c) => c.name === n)), 'Unknown scene');
const check = async (c) => {
  const data = await readFile(join(root, c.name + '.js'));
  assert.equal(createHash('sha256').update(data).digest('hex'), c.sha256, c.name);
};
for (const c of selected) await check(c);
const run = spawnSync(executable, [root, ...args], { stdio: 'inherit' });
if (run.error) throw run.error;
assert.equal(run.status, 0, 'Native JS replay failed');
for (const c of selected) {
  await check(c);
  const path = join(
    root,
    'results',
    process.platform === 'darwin' ? 'macos' : process.platform,
    c.name + '.json',
  );
  const report = JSON.parse(await readFile(path, 'utf8'));
  assert(!report.debug, 'Build tide-js with --release');
  await writeFile(path, JSON.stringify({ ...report, sha256: c.sha256 }, null, 2));
}
