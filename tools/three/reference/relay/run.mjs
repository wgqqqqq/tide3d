// Run from the repository root after building both hosts.
import { mkdirSync, writeFileSync as write, rmSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { root, strict, build, html } from './compiler.mjs';
import { replay } from './driver.mjs';
import { native, captureWeb } from '../capture-run.mjs';
const [host = 'web', ...names] = process.argv.slice(2);
assert.ok(['web', 'metal', 'quickjs'].includes(host));
const out = resolve(process.env.RELAY_OUT || 'target/relay');
let ok = true;
for (const id of names.length ? names : ['one', 'two', 'three']) {
  assert.match(id, /^[a-z0-9-]+$/);
  const entry = resolve(process.env.RELAY_ENTRY || join(root, id + '.ts'));
  const dir = join(out, id, host);
  mkdirSync(dir, { recursive: true });
  const profile = mkdtempSync(join(dir, 'profile-'));
  const file = join(dir, 'result.json');
  const report = { id, host, parts: {} };
  try {
    const diagnostic = strict(entry);
    if (diagnostic) throw Error(diagnostic);
    report.playable = (await build(entry)).buildId;
    if (host === 'quickjs') {
      for (const [name, input] of [
        ['edge', 'D:26,DEP:1'],
        ['short', 'D:25,DEP:1'],
      ]) {
        const child = spawnSync(
          process.execPath,
          [
            'tools/three/native/check-save.mjs',
            entry,
            '--input',
            input,
            '--fields',
            'x,lit,cells,uses',
          ],
          { encoding: 'utf8', timeout: 50000 },
        );
        const r = (report.parts[name] = JSON.parse(child.stdout));
        console.log(id, host, name, r.ok, r.saved, r.error ?? '');
        if (!r.ok || child.status !== 0) ok = false;
      }
    } else {
      for (const phase of ['save', 'resume', 'cleared']) {
        const folder = join(dir, phase);
        mkdirSync(folder, { recursive: true });
        const { bundle, buildId } = await build(
          entry,
          '(' + replay.toString() + ')(station,' + JSON.stringify(phase) + ')',
        );
        const result =
          host === 'web'
            ? await captureWeb(folder, bundle, false, profile, html)
            : native(folder, bundle, profile, phase !== 'save');
        report.parts[phase] = { buildId, ...result };
        console.log(
          id,
          host,
          phase,
          result.backend,
          Object.keys(result.states).length,
          result.states.contact?.trial ?? result.states.reload?.trial,
        );
      }
    }
  } catch (e) {
    ok = false;
    report.error = String(e);
    console.error(id, host, e);
  } finally {
    rmSync(profile, { recursive: true, force: true });
    write(file, JSON.stringify(report, null, 2) + '\n');
  }
}
if (!ok) process.exitCode = 1;
