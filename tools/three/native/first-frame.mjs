// Exercise the exact template copied by "cargo tide new --lang ts|js".
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { execute } from '../../agent/cli.mjs';
import { threeSource } from './upstream.mjs';

const usage = 'cargo tide starter [--host macos|web] [--json]';

async function main() {
  const { values } = parseArgs({
    options: {
      host: { type: 'string', default: process.platform === 'darwin' ? 'macos' : 'web' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(usage);
  if (!['web', 'macos'].includes(values.host)) throw Error(usage);
  if (values.host === 'macos' && process.platform !== 'darwin')
    throw Error('The macos host requires macOS. Try --host web.');
  // npm ci removes node_modules. Never run it over an existing installation.
  const modules = join(import.meta.dirname, 'node_modules');
  if (!process.env.ESBUILD && !existsSync(modules)) {
    console.error('Installing the locked scene tools in tools/three/native…');
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-fund', '--no-audit'], {
      cwd: import.meta.dirname,
      shell: process.platform === 'win32',
      stdio: ['ignore', 2, 2],
    });
  }
  if (!process.env.ESBUILD && !existsSync(join(modules, 'esbuild/package.json')))
    throw Error(
      'Missing esbuild. Run npm ci --prefix tools/three/native to repair the installation.',
    );
  console.error(
    'Preparing ' +
      values.host +
      ' and rendering offscreen. The first Rust build may take several minutes.',
  );
  const { status, report } = await execute([
    'simulate',
    '--entry',
    'tools/three/native/starter.js',
    '--host',
    values.host,
    '--ticks',
    '1',
  ]);
  process.exitCode = status;
  if (report.png)
    await writeFile(join(dirname(report.png), 'THREE-LICENSE.txt'), await threeSource()('LICENSE'));
  if (values.json) return console.log(JSON.stringify(report));
  if (status) return console.error(report.error?.message || JSON.stringify(report.diagnostics));
  console.log('First frame · ' + report.profile.backend + ' · ' + report.png);
  console.log('Next: cargo tide new ../my-game --lang ts');
}

main().catch((error) => {
  if (process.argv.includes('--json'))
    console.log(
      JSON.stringify({ ok: false, error: { code: 'TIDE_STARTER', message: error.message } }),
    );
  else console.error(error.message);
  process.exitCode = 1;
});
