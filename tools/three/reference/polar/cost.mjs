// No build output, observer, README, WebKit host, or engine code is counted.
// Usage: PRETTIER=/path/to/prettier node tools/three/reference/polar/cost.mjs
import {
  readFileSync as read,
  readdirSync,
  writeFileSync as write,
  mkdtempSync,
  mkdirSync,
  rmSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main, out } from './harness.mjs';
import { dirname } from 'node:path';
const prettier = process.env.PRETTIER || 'prettier';
const scratch = mkdtempSync(join(tmpdir(), 'tide-polar-'));
function count(folder, to) {
  const files = {};
  let loc = 0,
    raw = 0;
  const paths = readdirSync(folder, { recursive: true })
    .filter((x) => x.endsWith('.ts'))
    .sort();
  mkdirSync(to, { recursive: true });
  for (const file of paths) {
    const content = read(join(folder, file), 'utf8');
    const code = execFileSync(
      prettier,
      [
        '--no-config',
        '--no-editorconfig',
        '--single-quote',
        '--print-width',
        '100',
        '--parser',
        'typescript',
      ],
      { input: content, encoding: 'utf8' },
    );
    mkdirSync(dirname(join(to, file)), { recursive: true });
    write(join(to, file), code);
    const lines = (s) => s.split('\n').filter((l) => l.trim()).length;
    const n = (files[file] = { loc: lines(code), raw: lines(content) });
    loc += n.loc;
    raw += n.raw;
  }
  return { loc, raw, files };
}
try {
  const measurement = {
    prettier: execFileSync(prettier, ['--version'], { encoding: 'utf8' }).trim(),
  };
  for (const side of ['vanilla', 'engine']) {
    const data = (measurement[side] = {});
    for (const v of ['v1', 'v2']) {
      data[v] = count(dirname(main(side === 'vanilla', v)), join(scratch, side, v));
    }
    const r = spawnSync('git', ['diff', '--no-index', '--numstat', '--no-renames', 'v1', 'v2'], {
      cwd: join(scratch, side),
      encoding: 'utf8',
    });
    if (![0, 1].includes(r.status)) throw Error(r.stderr);
    const rows = r.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'));
    data.change = {
      added: rows.reduce((a, x) => a + Number(x[0]), 0),
      removed: rows.reduce((a, x) => a + Number(x[1]), 0),
      files: rows.length,
    };
  }
  mkdirSync(out, { recursive: true });
  write(join(out, 'cost.json'), JSON.stringify(measurement, null, 2) + '\n');
  console.log(measurement);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
