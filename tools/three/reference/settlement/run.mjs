import { resolve, join, dirname } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  existsSync,
  copyFileSync,
  writeFileSync as write,
  readFileSync as read,
} from 'node:fs';
import assert from 'node:assert/strict';
import { bundleGame } from '../../native/game-bundle.mjs';
import { native, captureWeb } from '../capture-run.mjs';
const [sample = 'nightport-storm', size = '100', host = 'both', mode = 'hire'] =
  process.argv.slice(2);
assert.ok(['nightport-storm', 'outpost'].includes(sample));
assert.ok(['web', 'macos', 'both'].includes(host));
assert.ok(['100', '1000', '10000'].includes(size));
assert.ok(['hire', 'wait'].includes(mode));
const wait = mode === 'wait';
const output = resolve('target/settlement', sample, size, wait ? 'wait' : '.');
const { bundle, buildId } = await bundleGame('examples/' + sample + '/main.ts', {
  plugins: [
    {
      name: 'settlement-replay',
      setup(api) {
        api.onLoad({ filter: /industry[/\\]shift\.ts$/ }, ({ path }) => {
          const source = read(path, 'utf8');
          assert.match(source, /const population = 100;/);
          return {
            loader: 'ts',
            resolveDir: dirname(path),
            contents: source.replace('const population = 100;', 'const population = ' + size + ';'),
          };
        });
        api.onLoad({ filter: /(outpost|nightport-storm)[/\\]main\.ts$/ }, ({ path }) => ({
          loader: 'ts',
          resolveDir: dirname(path),
          contents:
            read(path, 'utf8') +
            '\nimport {measure} from ' +
            JSON.stringify(resolve('tools/three/reference/settlement/probe.js')) +
            ';measure(game,' +
            wait +
            ');',
        }));
      },
    },
  ],
});
const html = read('tools/three/native/game.html', 'utf8');
async function run(platform) {
  const dir = join(output, platform);
  mkdirSync(dir, { recursive: true });
  const profile = mkdtempSync(join(dir, 'profile-'));
  const start = (cold) =>
    platform === 'macos'
      ? native(dir, bundle, profile, cold)
      : captureWeb(dir, bundle, false, profile, html);
  try {
    console.log('Starting', sample, size, platform);
    const first = await start(false);
    const log = join(dir, 'surface-timing.json');
    if (existsSync(log)) copyFileSync(log, join(dir, 'first-timing.json'));
    const second = await start(true);
    const states = { ...first.states, ...second.states };
    const report = { sample, platform, size, mode, buildId, first, second };
    write(join(dir, 'result.json'), JSON.stringify(report, null, 2) + '\n');
    const { hero, storm, halt, detour, shipping, reload, away, recovered, clear, reset } =
      Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.supply]));
    assert.equal(hero.population, +size);
    assert.ok(!hero.blocked && storm.blocked && storm.stock < hero.stock);
    assert.ok(halt.stalled && halt.workers && !halt.hired && !halt.inTransit && !halt.stock);
    if (wait) {
      assert.ok(!shipping.inTransit && !shipping.spent && !shipping.hired && shipping.away);
      assert.ok(reload.tick === 485 && reload.stalled && reload.away);
      assert.ok(away.stalled && !away.awayGoods && !away.delivered);
      assert.ok(clear.stalled && !clear.blocked && !clear.won && clear.rounds === 1);
      assert.equal(clear.produced, halt.produced);
      assert.ok(
        !recovered.stalled &&
          !recovered.spent &&
          recovered.delivered &&
          recovered.produced > halt.produced,
      );
      console.log(
        first.backend,
        'waited, output at clear',
        clear.produced,
        'credits',
        clear.credits,
        'later output',
        recovered.produced,
      );
      return states;
    }
    assert.ok(detour.stalled && detour.bypass && detour.hired && detour.spent > 0);
    assert.ok(
      shipping.away && shipping.retired > 0 && shipping.inTransit && shipping.checkpoint === 484,
    );
    assert.ok(reload.away && reload.tick === 485 && reload.elapsed === shipping.elapsed + 1);
    assert.equal(reload.inTransit, shipping.inTransit);
    assert.equal(reload.spent, shipping.spent);
    assert.ok(away.away && away.awayGoods === shipping.inTransit && away.produced > halt.produced);
    assert.ok(!recovered.away && recovered.retired && recovered.blocked && !recovered.stalled);
    assert.ok(
      clear.won === 1 && clear.rounds === 1 && !clear.blocked && clear.credits > halt.credits,
    );
    assert.ok(!reset.hired && !reset.spent && !reset.rounds && reset.tick <= 2);
    if (sample === 'nightport-storm') {
      assert.ok(states.shipping.docks.retired >= 9 && states.survey.docks.map);
      assert.ok(states.recovered.docks.retired >= 9);
    }
    console.log(
      first.backend,
      'in transit',
      shipping.inTransit,
      'offsite received',
      away.awayGoods,
      'output',
      clear.produced,
      'credits',
      clear.credits,
    );
    return states;
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
if (host === 'both') assert.deepEqual(await run('web'), await run('macos'));
else await run(host);
