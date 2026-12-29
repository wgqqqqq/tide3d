import { join, resolve, dirname } from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync as read,
  writeFileSync as write,
  copyFileSync,
  existsSync,
} from 'node:fs';
import assert from 'node:assert/strict';
import { bundleGame } from '../../native/game-bundle.mjs';
import { native, captureWeb } from '../capture-run.mjs';

const [host = 'both', policy = 'both'] = process.argv.slice(2);
assert.ok(['web', 'macos', 'both'].includes(host));
assert.ok(['yard', 'mill', 'both'].includes(policy));
const root = resolve('target/dispatch'),
  html = read('tools/three/native/game.html', 'utf8');
const entry = resolve('examples/nightport-dispatch/main.ts');
const playable = (await bundleGame(entry)).buildId;

function validate(states, policy) {
  const other = policy === 'mill' ? 'yard' : 'mill';
  const {
    hero,
    storm,
    launch,
    redirect,
    approach,
    shipping,
    reload,
    offsite,
    return: home,
    map,
    production,
    result,
    reset,
  } = Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.dispatch]));
  assert.equal(hero.population, 100);
  assert.ok(hero.blocked && hero.priority === policy && storm.blocked);
  assert.ok(storm.factories.every((x) => x.queued && x.stalled));
  assert.ok(launch.shipment.id === policy && launch.carriers > 0);
  assert.ok(redirect.priority === other && redirect.shipment.id === policy);
  assert.notDeepEqual(launch.aim, approach.aim);
  assert.ok(states.approach.skins > 0 && states.approach.pending === 0);
  assert.ok(hero.clip === 'Strike' && storm.clip === 'Idle');
  assert.ok(states.approach.intensity > 0 && states.dark.intensity === 0);
  assert.deepEqual(states.dark.dispatch, approach);
  assert.ok(
    shipping.shipment.id === policy &&
      shipping.away &&
      shipping.retired >= 9 &&
      shipping.checkpoint === 427,
  );
  assert.ok(reload.away && reload.priority === other && reload.tick === 428);
  assert.equal(reload.credits, shipping.credits);
  assert.deepEqual(reload.shipment, {
    ...shipping.shipment,
    elapsed: shipping.shipment.elapsed + 1,
  });
  assert.ok(offsite.away && offsite.offsite === 6 && offsite.shipment.id === other);
  assert.ok(offsite.crew && offsite.factories.find((x) => x.id === policy).makers > 0);
  assert.ok(!home.away && home.received === 6 && home.retired >= 9);
  assert.ok(map.map && map.priority === policy && map.received === 12);
  assert.ok(production.received === 24);
  assert.equal(result.last, policy === 'yard' ? 'MET' : 'MISSED');
  assert.deepEqual(
    result.factories.map((x) => x.produced),
    policy === 'yard' ? [9, 6] : [3, 18],
  );
  assert.ok(
    reset.tick === 3 &&
      reset.spent === 0 &&
      !reset.received &&
      !reset.last &&
      reset.priority === null,
  );
  for (const { dispatch: s } of Object.values(states)) {
    const [a, b] = s.factories;
    assert.equal(a.stock + a.consumed, a.delivered);
    assert.equal(b.stock + b.consumed, b.delivered);
    assert.equal(60 + a.produced * 16 + b.produced * 5, s.credits + s.spent);
    assert.equal(s.received + (s.shipment?.quantity ?? 0), 6 * (a.orders + b.orders));
    assert.equal(s.spent, 2 * (a.orders + b.orders));
    assert.equal(s.gatherers + s.carriers + s.makers + s.idle, s.population);
  }
  console.log(
    policy,
    'output',
    result.goal.hulls,
    result.goal.cells,
    'credits',
    result.credits,
    result.last,
  );
}

for (const first of policy === 'both' ? ['yard', 'mill'] : [policy]) {
  const { bundle, buildId } = await bundleGame(entry, {
    plugins: [
      {
        name: 'dispatch-driver',
        setup(api) {
          api.onLoad({ filter: /nightport-dispatch[/\\]main\.ts$/ }, ({ path }) => ({
            loader: 'ts',
            resolveDir: dirname(path),
            contents:
              read(path, 'utf8') +
              '\nimport {replay} from ' +
              JSON.stringify(resolve('tools/three/reference/dispatch/probe.js')) +
              ';replay(game,"' +
              first +
              '");',
          }));
        },
      },
    ],
  });
  let reference;
  for (const platform of host === 'both' ? ['web', 'macos'] : [host]) {
    console.log('Starting', first, platform);
    const dir = join(root, first, platform);
    mkdirSync(dir, { recursive: true });
    const profile = mkdtempSync(join(dir, 'profile-'));
    try {
      const run = (cold) =>
        platform === 'macos'
          ? native(dir, bundle, profile, cold)
          : captureWeb(dir, bundle, false, profile, html);
      const before = await run(false);
      const log = join(dir, 'surface-timing.json');
      if (existsSync(log)) copyFileSync(log, join(dir, 'first-timing.json'));
      const after = await run(true);
      const states = { ...before.states, ...after.states };
      write(
        join(dir, 'result.json'),
        JSON.stringify({ first, platform, playable, buildId, before, after }, null, 2) + '\n',
      );
      validate(states, first);
      if (reference) assert.deepEqual(reference, states);
      reference = states;
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  }
}
