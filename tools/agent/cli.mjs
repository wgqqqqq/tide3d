// Agent protocol v1. The host owns stepping, rendering and measurements.
// The runner owns reproducible inputs, artifact checks and command semantics.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { hash, load, save, saveCapture } from './archive.mjs';

const help = `cargo tide simulate [--entry FILE] [--input FILE] [--seed N] [--ticks N] [--headless]
cargo tide simulate --run ID [--headless]
cargo tide inspect scene|materials --run ID [--tick N]
cargo tide screenshot --run ID [--tick N] [--camera player]
cargo tide profile [--entry FILE --input FILE --seed N --ticks N | --run ID] [--frames N]

Add --json for one versioned report. Use --host macos|web except with inspect.
Defaults: examples/alpha-1/main.ts, no input, seed 42, 180 ticks at 60 Hz, macos,
60 profile frames. --headless runs QuickJS logic on macos without a GPU.
Add --diagnostic to simulate, screenshot or profile for a preview with material errors.
Use --run only with trusted local IDs. See docs/runner.md.`;

const options = {
  json: { type: 'boolean' },
  headless: { type: 'boolean' },
  diagnostic: { type: 'boolean' },
  ...Object.fromEntries(
    ['run', 'entry', 'input', 'host', 'seed', 'ticks', 'tick', 'camera', 'frames'].map((name) => [
      name,
      { type: 'string' },
    ]),
  ),
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function integer(value, name, min, max) {
  check(
    /^[0-9]+$/.test(value) && Number(value) >= min && Number(value) <= max,
    `Expected ${name} to be an integer in ${min}..${max}`,
  );
  return Number(value);
}

function parse(argv) {
  const { values, positionals, tokens } = parseArgs({
    args: argv,
    options,
    allowPositionals: true,
    tokens: true,
  });
  const [command, target] = positionals;
  const inspect = command === 'inspect';
  const screenshot = command === 'screenshot';
  check(
    ['simulate', 'profile', 'inspect', 'screenshot'].includes(command),
    'Unknown Agent command',
  );
  check(
    inspect
      ? positionals.length === 2 && ['scene', 'materials'].includes(target)
      : positionals.length === 1,
    inspect ? 'Expected inspect scene|materials' : 'Unexpected positional argument',
  );
  const allowed = new Set(['json', 'run']);
  if (!inspect) allowed.add('host').add('diagnostic');
  if (inspect || screenshot) {
    check(values.run, 'Expected --run ID');
    allowed.add('tick');
    if (screenshot) allowed.add('camera');
  } else {
    if (!values.run) for (const key of ['entry', 'input', 'seed', 'ticks']) allowed.add(key);
    allowed.add(command === 'profile' ? 'frames' : 'headless');
  }
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    check(allowed.delete(token.name), 'Unexpected or repeated option --' + token.name);
    check(token.value !== '', 'Empty option --' + token.name);
  }
  check(!values.host || ['macos', 'web'].includes(values.host), 'Expected --host macos|web');
  check(!(values.headless && values.host === 'web'), '--headless requires --host macos');
  check(!values.camera || values.camera === 'player', 'Only --camera player is supported');
  if (values.tick !== undefined) values.tick = integer(values.tick, '--tick', 0, 1_000_000);
  values.frames =
    command === 'profile' ? integer(values.frames ?? '60', '--frames', 1, 100_000) : 0;
  if (!values.run) {
    values.entry ??= 'examples/alpha-1/main.ts';
    values.seed = integer(values.seed ?? '42', '--seed', 0, 0xffffffff);
    values.ticks = integer(values.ticks ?? '180', '--ticks', 0, 1_000_000);
  }
  return { command, target, ...values };
}

// A scene snapshot can include level-defined inspections. Keep engine
// bookkeeping and other inspect targets out of the scene report. Copy the
// details before the CLI envelope so a snapshot cannot override its metadata.
function sceneDetails(snapshot) {
  const details = { ...snapshot };
  for (const key of [
    'tick',
    'seed',
    'scene',
    'materials',
    'hud',
    'ui',
    'sceneSync',
    'events',
    'diagnostics',
    'bridge',
  ])
    delete details[key];
  return details;
}

function validate(input) {
  check(input?.version === 1 && Array.isArray(input.events), 'Expected {version:1,events:[...]}');
  let previous = 1;
  for (const [index, event] of input.events.entries()) {
    check(
      Number.isInteger(event?.tick) &&
        event.tick >= previous &&
        event.tick <= 1_000_000 &&
        typeof event.action === 'string' &&
        event.action.trim() &&
        typeof event.pressed === 'boolean' &&
        Object.keys(event).length === 3,
      `Invalid input event ${index}. Expected ordered {tick,action,pressed} from tick 1`,
    );
    previous = event.tick;
  }
}

function validateResult(result, { ticks, headless, capture, frames }) {
  const { snapshots, events, diagnostics, profile, png } = result;
  check(
    Array.isArray(snapshots) && snapshots[0]?.tick === 0 && snapshots.at(-1)?.tick === ticks,
    'Missing initial or final snapshot',
  );
  for (const snapshot of [snapshots[0], snapshots.at(-1)]) {
    check(
      Array.isArray(snapshot.scene) &&
        Array.isArray(snapshot.materials) &&
        Object.hasOwn(snapshot, 'hud'),
      'Expected scene, materials and HUD in each snapshot',
    );
  }
  const inRange = (item) => Number.isInteger(item?.tick) && item.tick >= 0 && item.tick <= ticks;
  check(
    Array.isArray(events) &&
      events.every(inRange) &&
      Array.isArray(diagnostics) &&
      diagnostics.every((issue) => inRange(issue) && issue.code && issue.severity),
    'Incomplete host report',
  );
  check(profile?.frames === (headless ? 0 : Math.max(frames, 1)), 'Incomplete frame measurements');
  if (frames) {
    for (const field of ['cpuMs', 'queueMs']) {
      const samples = profile[field]?.samples;
      check(
        Array.isArray(samples) &&
          samples.length === frames &&
          samples.every((value) => Number.isFinite(value) && value >= 0),
        'Incomplete profile for ' + field,
      );
    }
  }
  if (capture) {
    check(
      Buffer.isBuffer(png) &&
        png.length > 45 &&
        png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
        png.toString('ascii', 12, 16) === 'IHDR' &&
        png.readUInt32BE(16) &&
        png.readUInt32BE(20) &&
        png.subarray(-12).toString('hex') === '0000000049454e44ae426082',
      'Missing or incomplete PNG',
    );
  } else {
    check(!png, 'Host returned an unexpected image');
  }
}

const suggestions = {
  TIDE_ARGUMENTS: 'Check cargo tide simulate --help.',
  TIDE_INPUT: 'Check the replay version, event order and field types.',
  TIDE_ARCHIVE: 'Use an intact local run ID or simulate again.',
  TIDE_BUILD: 'Check the TS entry, dependencies and host toolchain.',
  TIDE_ENGINE_CHANGED: 'Use the original engine checkout or create a new run.',
  TIDE_HOST:
    'Check the host or renderer. Try simulate --headless to inspect errors or --diagnostic for a preview.',
  TIDE_OUTPUT: 'Check permissions and free space in target/agent.',
};

export async function execute(argv, { root = process.cwd(), runtime } = {}) {
  let code = 'TIDE_ARGUMENTS';
  try {
    const args = parse(argv);
    const { command, target } = args;
    const inspect = command === 'inspect';
    const screenshot = command === 'screenshot';
    let source, bundle;
    if (args.run) {
      code = 'TIDE_ARCHIVE';
      ({ record: source, bundle } = await load(root, args.run));
      validate(source.input);
      check(
        ['macos', 'web'].includes(source.host) &&
          source.tickHz === 60 &&
          Number.isInteger(source.ticks) &&
          source.ticks >= 0 &&
          source.ticks <= 1_000_000 &&
          Number.isInteger(source.seed) &&
          source.seed >= 0 &&
          source.seed <= 0xffffffff,
        'Invalid archived run parameters',
      );
      code = 'TIDE_ARGUMENTS';
      check((args.tick ?? 0) <= source.ticks, '--tick exceeds run length');
    } else {
      code = 'TIDE_INPUT';
      const input = args.input
        ? JSON.parse(await readFile(args.input, 'utf8'))
        : { version: 1, events: [] };
      validate(input);
      code = 'TIDE_BUILD';
      runtime ??= await import('./host.mjs');
      const built = await runtime.build(args.entry);
      check(
        built.bundle instanceof Uint8Array &&
          built.bundle.length &&
          built.buildId === hash(built.bundle),
        'Expected a nonempty bundle and matching SHA-256 buildId',
      );
      bundle = Buffer.from(built.bundle);
      source = {
        input,
        entry: args.entry,
        ticks: args.ticks,
        seed: args.seed,
        buildId: built.buildId,
        engineId: await runtime.engineId(),
      };
    }

    const { buildId, engineId, seed, entry, input } = source;
    const host = args.host ?? source.host ?? 'macos';
    const tick = args.tick ?? source.ticks;
    const cached = inspect && (tick === 0 || tick === source.ticks);
    const diagnostic = inspect ? source.diagnostic : Boolean(args.diagnostic);
    const meta = { version: 1, command, buildId, engineId, host, seed, tickHz: 60, diagnostic };
    const headless = inspect
      ? host === 'macos'
      : command === 'simulate' && (args.headless ?? (!args.host && Boolean(source.headless)));
    check(!headless || host === 'macos', '--headless requires --host macos');
    const capture = screenshot || (command === 'simulate' && !headless);
    const inputs = input.events.filter((event) => event.tick <= tick);
    let initial, final, events, diagnostics, profile, png;
    if (cached) {
      final = tick === 0 ? source.initial : source.final;
      events = source.events.filter((event) => event.tick <= tick);
      diagnostics = source.diagnostics.filter((item) => item.tick <= tick);
    } else {
      if (args.run) {
        code = 'TIDE_ENGINE_CHANGED';
        runtime ??= await import('./host.mjs');
        check(
          (await runtime.engineId()) === engineId,
          'The engine revision has changed since this run',
        );
      }
      code = 'TIDE_HOST';
      const request = {
        bundle,
        host,
        headless,
        seed,
        ticks: tick,
        diagnostic,
        events: inputs,
        capture,
        frames: args.frames,
        measureTimings: args.frames > 0,
      };
      const result = await runtime.run(request);
      validateResult(result, request);
      code = 'TIDE_ENGINE_CHANGED';
      check(
        (await runtime.engineId()) === engineId,
        'The engine revision changed during execution',
      );
      initial = result.snapshots[0];
      final = result.snapshots.at(-1);
      ({ events, diagnostics, profile, png } = result);
    }

    code = 'TIDE_OUTPUT';
    if (inspect) {
      return {
        status: 0,
        report: {
          ...(target === 'scene' && sceneDetails(final)),
          ...meta,
          ok: true,
          runId: args.run,
          tick,
          target,
          source: cached ? 'archive' : 'replay',
          [target]: final[target],
          hud: final.hud,
          events,
          diagnostics,
        },
      };
    }
    const image = png
      ? { layers: '3d+hud', width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
      : null;
    if (screenshot) {
      const path = await saveCapture(root, args.run, host, tick, png);
      return {
        status: 0,
        report: {
          ...meta,
          ok: true,
          runId: args.run,
          tick,
          camera: 'player',
          ...image,
          png: path,
          diagnostics,
        },
      };
    }
    const ok = !diagnostics.some((item) => item.severity === 'error');
    const report = {
      ...meta,
      ok,
      entry,
      parentRunId: args.run ?? null,
      headless,
      ticks: tick,
      frames: profile.frames,
      inputEvents: inputs.length,
      ignoredInputEvents: input.events.length - inputs.length,
      events,
      diagnostics,
      final,
      profile,
      image,
    };
    const archive = await save(root, { ...report, input, initial }, bundle, png);
    return { status: ok ? 0 : 2, report: { ...report, ...archive } };
  } catch (error) {
    const message = error.message ?? String(error);
    const diagnostic = {
      code,
      severity: 'error',
      tick: null,
      entityId: null,
      assetId: null,
      evidence: message,
      suggestion: suggestions[code],
    };
    return {
      status: 1,
      report: {
        version: 1,
        command: argv[0],
        ok: false,
        error: { code, message },
        diagnostics: [diagnostic],
      },
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  if (argv.length === 2 && ['--help', '-h'].includes(argv[1])) {
    console.log(help);
  } else {
    const { status, report } = await execute(argv);
    process.exitCode = status;
    console.log(JSON.stringify(report, null, argv.includes('--json') ? 0 : 2));
  }
}
