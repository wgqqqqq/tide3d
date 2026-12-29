// Two independent QuickJS processes share one disposable native save directory.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { bundleGame } from './game-bundle.mjs';

const help = `node tools/three/native/check-save.mjs ENTRY.ts [--input D:26,DEP:1] [--fields x,z,lit]
Run trusted Game code in headless QuickJS. Each segment holds letters for N ticks
(- releases all keys). Save on the last tick. At startup and after each tick publish
scene.userData.trial as JSON. Defaults: P:1 and every top-level trial field.`;

function fail(code, message) {
  throw Object.assign(Error(message), { code });
}

function commands(input) {
  return input.split(',').map((segment) => {
    const match = /^([A-Z]+|-):([1-9]\d*)$/.exec(segment);
    if (!match || new Set(match[1]).size !== match[1].length)
      fail('INPUT', 'Expected D:26,DEP:1 or D:26,-:1,P:1. Invalid segment ' + segment);
    return { keys: match[1] === '-' ? '' : match[1], ticks: Number(match[2]) };
  });
}

const report = { version: 1, runtime: 'QuickJS', headless: true, ok: false };
const target = resolve(
  process.env.CARGO_TARGET_DIR || join(import.meta.dirname, '../../../target'),
);
const bin = join(target, 'release', process.platform === 'win32' ? 'tide-agent.exe' : 'tide-agent');

function prepareHost() {
  if (existsSync(bin)) return;
  report.phase = 'build';
  const args = ['build', '--locked', '--release', '-p', 'tide3d-js', '--bin', 'tide-agent'];
  const build = spawnSync(process.env.CARGO || 'cargo', [...args, '--target-dir', target], {
    encoding: 'utf8',
  });
  if (build.error || build.status !== 0)
    fail(
      'BUILD_FAILED',
      'Run cargo ' + args.join(' ') + '\n' + (build.error?.message ?? build.stderr),
    );
}

async function run(dir, phase, input) {
  report.phase = phase;
  const result = join(dir, 'result.json');
  await rm(result, { force: true });
  const request = { headless: true, checkSave: true, input };
  await writeFile(join(dir, 'request.json'), JSON.stringify(request));
  const host = spawnSync(bin, [dir], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, TIDE_SAVE_DIR: join(dir, 'saves') },
  });
  if (host.error || host.status !== 0)
    fail(
      'HOST_FAILED',
      host.error?.message ?? (host.stderr.trim() || 'Host stopped ' + host.signal),
    );
  const state = JSON.parse(await readFile(result, 'utf8'));
  if (!state) fail('START', 'Call game.start() and wait for the renderer to be ready');
  report[phase] = { pid: host.pid, tick: state.tick, io: state.io };
  return state;
}

async function check(dir, input, fields) {
  const first = await run(dir, 'save', input);
  report.fields = fields ?? Object.keys(first.final);
  const select = (trial) => Object.fromEntries(report.fields.map((k) => [k, trial[k]]));
  report.initial = select(first.initial);
  report.saved = select(first.final);
  const write = first.io.findLast((event) => event.op === 'write');
  if (!write || write.tick !== report.ticks || first.tick !== report.ticks)
    fail('NO_SAVE', 'Check the key binding and call game.save() on the last input tick');
  const name = 'slot-' + Buffer.from(write.key).toString('hex') + '.json';
  report.slot = { key: write.key, bytes: (await stat(join(dir, 'saves', name))).size };
  const cold = await run(dir, 'reload', []);
  report.restored = select(cold.initial);
  const read = cold.io.find((event) => event.key === write.key);
  if (cold.tick !== 0 || read?.op !== 'read' || !read.hit)
    fail('NO_LOAD', 'Call game.load() at startup with the same saveKey before writing');
  const missing = report.fields.filter((k) =>
    [first.initial, first.final, cold.initial].some((row) => !Object.hasOwn(row, k)),
  );
  if (missing.length)
    fail('MISSING_FIELD', 'Publish trial fields at startup and after steps: ' + missing.join(', '));
  report.differences = report.fields.filter(
    (k) => !isDeepStrictEqual(report.saved[k], report.restored[k]),
  );
  if (report.differences.length)
    fail('RESTORE_MISMATCH', 'Compare saved and restored fields: ' + report.differences.join(', '));
  if (isDeepStrictEqual(report.initial, report.saved))
    fail('UNCHANGED', 'Choose inputs and fields that change the observed state before saving');
  report.ok = true;
  report.phase = 'complete';
}

async function main() {
  report.phase = 'arguments';
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      input: { type: 'string', default: 'P:1' },
      fields: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(help);
  if (positionals.length !== 1 || !/\.[cm]?[jt]s$/i.test(positionals[0]))
    fail('USAGE', 'Provide exactly one JS or TS game entry');
  const entry = resolve(positionals[0]);
  if (!existsSync(entry)) fail('ENTRY', 'Cannot find JS/TS game entry ' + entry);
  const input = commands(values.input);
  const fields = values.fields?.split(',').map((key) => key.trim());
  if (fields && (fields.includes('') || new Set(fields).size !== fields.length))
    fail('FIELDS', 'Choose distinct comma-separated top-level trial fields');
  report.ticks = input.reduce((sum, cmd) => sum + cmd.ticks, 0);
  if (report.ticks > 36000) fail('INPUT', 'Use at most 36000 ticks');
  report.input = values.input;
  report.phase = 'bundle';
  // The entry is relative to the caller. SDK and build inputs are repo-relative.
  process.chdir(resolve(import.meta.dirname, '../../..'));
  const { bundle, buildId } = await bundleGame(entry, {
    before: [join(import.meta.dirname, 'save-probe.js')],
  });
  report.buildId = buildId;
  prepareHost();
  const dir = await mkdtemp(join(tmpdir(), 'tide-check-save-'));
  try {
    await writeFile(join(dir, 'bundle.js'), bundle);
    await check(dir, input, fields);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log(JSON.stringify(report));
}

main().catch((error) => {
  report.ok = false;
  report.error = {
    code: error.code ?? report.phase.toUpperCase() + '_FAILED',
    message: error.message,
  };
  if (report.phase === 'arguments') report.error.usage = help;
  if (report.phase === 'bundle' && /MODULE_NOT_FOUND/.test(error.code))
    report.error.hint =
      'Run npm ci --prefix tools/three/native from the Tide3D repo root and check ESBUILD';
  if (report.phase === 'bundle' && error.message.includes('git -C '))
    report.error.hint =
      'Set THREE_DIR to a three.js checkout containing r188 (default ../three.js)';
  console.log(JSON.stringify(report));
  process.exitCode = 1;
});
