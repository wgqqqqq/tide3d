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
const root = resolve('target/trade'),
  html = read('tools/three/native/game.html', 'utf8');
const entry = resolve('examples/nightport-trade/main.ts');
const playable = (await bundleGame(entry)).buildId;

function validate(states, policy) {
  const {
    hero,
    launch,
    quotes,
    fleet,
    shipping,
    reload,
    receipt,
    map,
    result,
    second,
    auto,
    merchants,
    finish,
    reset,
  } = Object.fromEntries(Object.entries(states).map(([k, v]) => [k, v.trade]));
  assert.equal(Object.keys(states).length, 14);
  const first = policy === 'yard' ? 1 : 2,
    other = 3 - first;
  assert.equal(hero.priority, policy);
  assert.ok(hero.blocked && hero.carriers.every((x) => !x.active));
  assert.deepEqual(
    hero.sites.map((x) => x.decision),
    ['sell', 'buy', 'buy'],
  );
  assert.equal(launch.sites[first].incoming, 8);
  assert.equal(launch.sites[other].incoming, 4);
  assert.equal(launch.sites[first].decision, 'hold');
  assert.ok(launch.carriers.every((x) => x.active && x.quantity === 4));
  assert.equal(quotes.priority, quotes.sites[other].id);
  assert.ok(quotes.markets && !fleet.markets);
  assert.deepEqual(
    fleet.carriers.map((x) => x.to),
    launch.carriers.map((x) => x.to),
  );
  assert.equal(new Set(fleet.positions.map((x) => x.join(','))).size, 3);
  for (const [i, p] of fleet.positions.entries()) assert.notDeepEqual(p, launch.positions[i]);
  assert.equal(shipping.mode, 1);
  assert.ok(states.shipping.skins > 0 && states.shipping.pending === 0);
  assert.equal(shipping.saved, 254);
  assert.equal(reload.tick, 255);
  assert.equal(reload.mode, 1);
  assert.equal(reload.priority, shipping.priority);
  assert.equal(reload.credits, shipping.credits);
  assert.deepEqual(
    reload.carriers,
    shipping.carriers.map((x) => ({ ...x, elapsed: x.elapsed + 1 })),
  );
  assert.equal(receipt.mode, 0);
  assert.equal(receipt.delivered, 12);
  assert.equal(receipt.sites[first].delivered, 8);
  assert.equal(receipt.sites[other].delivered, 4);
  assert.ok(receipt.earned > 0 && receipt.credits > 240);
  assert.ok(receipt.carriers.every((x) => x.trips === 1 && x.quantity === 0 && x.active));
  assert.equal(map.mode, 2);
  assert.equal(result.last, policy === 'yard' ? 'MET' : 'MISSED');
  // The same D preference draws different loads if delivery one left surplus.
  const balanced = policy === 'yard';
  assert.deepEqual(
    second.carriers.map((x) => x.quantity),
    balanced ? [4, 4, 4] : [4, 2, 4],
  );
  assert.equal(second.sites[2].stock, balanced ? 0 : 2);
  assert.equal(second.sites[2].incoming, balanced ? 8 : 6);
  assert.equal(second.sites[2].decision, 'hold');
  assert.ok(second.carriers.every((x) => x.active));
  assert.equal(second.priority, 'mill');
  assert.equal(auto.priority, null);
  assert.ok(merchants.markets && merchants.decisions > quotes.decisions);
  assert.equal(finish.delivered, balanced ? 24 : 22);
  assert.equal(finish.last, balanced ? 'MET' : 'MISSED');
  assert.equal(finish.won, balanced ? 2 : 0);
  assert.equal(finish.credits, balanced ? 432 : 420);
  assert.ok(reset.tick < 10 && !reset.delivered && !reset.spent && !reset.won);
  for (const { trade: s } of Object.values(states)) {
    const sum = (key) => s.sites.reduce((n, i) => n + i[key], 0);
    assert.equal(
      sum('stock') + sum('consumed') + s.carriers.reduce((n, v) => n + v.quantity, 0),
      24 + sum('produced'),
    );
    assert.equal(s.delivered, sum('delivered'));
    assert.equal(s.credits, 240 + s.earned - s.spent);
    assert.equal(sum('cash') + s.credits + 2 * sum('orders'), 30240);
    for (const i of s.sites) {
      assert.equal(
        i.incoming,
        s.carriers.filter((v) => v.to === i.id).reduce((n, v) => n + v.quantity, 0),
      );
    }
  }
  console.log(
    policy,
    'first',
    result.last,
    'won',
    finish.won,
    'delivered',
    finish.delivered,
    'profit',
    finish.profit,
  );
}

for (const first of policy === 'both' ? ['yard', 'mill'] : [policy]) {
  const { bundle, buildId } = await bundleGame(entry, {
    plugins: [
      {
        name: 'trade-driver',
        setup(api) {
          api.onLoad({ filter: /nightport-trade[/\\]main\.ts$/ }, ({ path }) => ({
            loader: 'ts',
            resolveDir: dirname(path),
            contents:
              read(path, 'utf8') +
              '\nimport {replay} from ' +
              JSON.stringify(resolve('tools/three/reference/trade/probe.js')) +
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
