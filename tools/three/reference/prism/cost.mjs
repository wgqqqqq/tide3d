// Both games use the same formatter and TS width as the Polar trial.
// Count submitted TS, not host, playback instructions, build output or libraries.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync as read,
  readdirSync,
  writeFileSync as write,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
const prettier = process.env.PRETTIER || 'prettier';
const scratch = mkdtempSync(join(tmpdir(), 'prism-count-'));
const measurement = {
  prettier: execFileSync(prettier, ['--version'], { encoding: 'utf8' }).trim(),
  width: 100,
};
const lines = (s) => s.split('\n').filter((x) => x.trim()).length;
function count(folder, to) {
  const files = {};
  let loc = 0,
    raw = 0;
  for (const name of readdirSync(folder, { recursive: true })
    .filter((x) => x.endsWith('.ts'))
    .sort()) {
    const text = read(join(folder, name), 'utf8');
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
      { input: text, encoding: 'utf8' },
    );
    mkdirSync(dirname(join(to, name)), { recursive: true });
    write(join(to, name), code);
    files[name] = {
      raw: lines(text),
      loc: lines(code),
      sha256: createHash('sha256').update(text).digest('hex'),
    };
    loc += lines(code);
    raw += lines(text);
  }
  return { loc, raw, files };
}
function diff(cwd, a, b) {
  const d = spawnSync('git', ['diff', '--no-index', '--no-renames', '--numstat', a, b], {
    cwd,
    encoding: 'utf8',
  });
  if (![0, 1].includes(d.status)) throw Error(d.stderr);
  const rows = d.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((x) => x.split('\t'));
  return {
    added: rows.reduce((t, x) => t + Number(x[0]), 0),
    removed: rows.reduce((t, x) => t + Number(x[1]), 0),
    files: rows.length,
  };
}
try {
  for (const author of ['three', 'tide']) {
    const data = (measurement[author] = {});
    for (const v of ['v1', 'v2'])
      data[v] = count(join(import.meta.dirname, v, author), join(scratch, author, v));
    data.change = diff(join(scratch, author), 'v1', 'v2');
    data.rawChange = diff(import.meta.dirname, join('v1', author), join('v2', author));
  }
  // Additional native adapter per version. These JS files are already
  // formatted, and shared by both versions, except for the two version-specific entry files.
  const port = {};
  for (const file of [
    'adapter.js',
    'canvas-host.js',
    'background.js',
    'sprites.js',
    'v2-host.js',
    'v2-port.js',
  ])
    port[file] = lines(read(join(import.meta.dirname, file), 'utf8'));
  measurement.three.nativePort = {
    files: port,
    nonblankJS: Object.values(port).reduce((a, b) => a + b, 0),
  };
  const out = resolve(process.env.PRISM_OUT || 'target/prism');
  mkdirSync(out, { recursive: true });
  write(join(out, 'cost.json'), JSON.stringify(measurement, null, 2) + '\n');
  console.log(measurement);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
