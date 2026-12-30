import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundleGame } from './game-bundle.mjs';

test('JS and TS starters build the same game without an automation driver', async (t) => {
  await mkdir('target', { recursive: true });
  const root = await mkdtemp(resolve('target', 'game test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ids = new Set();
  for (const lang of ['js', 'ts']) {
    const dir = join(root, lang);
    const create = () =>
      execFileSync(process.execPath, [join(import.meta.dirname, 'new.mjs'), dir, lang], {
        stdio: 'pipe',
      });
    create();
    const file = join(dir, 'main.' + lang);
    const { bundle, buildId, license } = await bundleGame(file);
    ids.add(buildId);
    assert.ok(license.length > 0);
    assert.doesNotMatch(bundle.toString(), /__tideAgent\s*=\s*(?:true|!0)/);
    if (lang === 'ts') {
      const config = JSON.parse(await readFile(join(dir, 'tsconfig.json'), 'utf8'));
      assert.ok(config.include.includes('assets.d.ts'));
      const modules = await readFile(join(dir, 'assets.d.ts'), 'utf8');
      assert.match(modules, /module '\*\.wav'.*Uint8Array/);
      await writeFile(join(dir, 'effect.wav'), Uint8Array.of(1, 2, 3));
      await writeFile(file, "import wav from './effect.wav'; globalThis.sample = wav;");
      const { bundle } = await bundleGame(file);
      const host = {};
      Function('globalThis', bundle.toString())(host);
      assert.deepEqual(host.sample, Uint8Array.of(1, 2, 3));
    }
    await writeFile(file, 'import "./backend.js";');
    await writeFile(join(dir, 'backend.js'), 'globalThis.userCode = "custom-local-backend";');
    assert.match((await bundleGame(file)).bundle.toString(), /custom-local-backend/);
    assert.throws(create);
    assert.equal(await readFile(file, 'utf8'), 'import "./backend.js";');
  }
  assert.equal(ids.size, 1);
});

// Core imports must never reach a kit, even before tree shaking. For explicit
// kits, measure the modules retained by the production game bundler.
test('production game bundles keep computation, gameplay and lane shaders independent', async (t) => {
  await mkdir('target', { recursive: true });
  const root = await mkdtemp(resolve('target', 'game imports-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, 'main.ts');
  const kitFiles = new Set([
    'kits', 'components', 'building', 'combat', 'third-person', 'world', 'party', 'squad', 'rpg',
    'hunt', 'encounter', 'network', 'network-regions', 'gpu-network', 'kernels/lanes', 'district',
    'flow', 'route', 'chase', 'traffic', 'logistics', 'trade', 'shipping', 'delivery', 'settlement',
  ].map((name) => name + '.js'));
  const systems = ['levels', 'physics', 'audio', 'ui', 'hud', 'models'];
  async function measure(symbol, suffix = '', source) {
    await writeFile(
      entry,
      source ?? `import { ${symbol} } from '@tide3d/engine${suffix}'; globalThis.selected = ${symbol};`,
    );
    let metadata;
    const { bundle } = await bundleGame(entry, {
      plugins: [
        {
          name: 'inspect-modules',
          setup(api) {
            api.initialOptions.metafile = true;
            api.onEnd(({ metafile }) => {
              metadata = metafile;
            });
          },
        },
      ],
    });
    const engineModules = (inputs) =>
      Object.entries(inputs)
        .filter(([id, info]) => id.startsWith('packages/engine/') && info.bytesInOutput !== 0)
        .map(([id]) => id.slice('packages/engine/'.length))
        .sort();
    const output = Object.values(metadata.outputs)[0].inputs;
    for (const file of ['loaders/GLTFLoader.js', 'native/model-loader.js']) {
      const present = Object.entries(output).some(
        ([id, info]) => id.endsWith(file) && info.bytesInOutput > 0,
      );
      assert.equal(present, symbol === 'Game+models', symbol + ' includes ' + file);
    }
    const modules = engineModules(output);
    const parsed = engineModules(metadata.inputs);
    if (suffix !== '/kits') assert.deepEqual(parsed.filter((id) => kitFiles.has(id)), [], symbol);
    if (suffix === '/compute') assert.deepEqual(parsed, modules);
    if (suffix === '/kits' && !source) {
      assert.ok(!parsed.includes('index.js'), symbol + ' imports the core barrel');
      assert.deepEqual(systems.filter((name) => modules.includes(name + '.js')), [], symbol);
      assert.ok(!modules.includes('game.js'), symbol);
    }
    t.diagnostic(`${symbol}${suffix} ${bundle.length} B · ${modules.join(', ')}`);
    return modules;
  }

  const compute = await measure('GpuKernel');
  assert.deepEqual(compute, ['gpu-kernel.js', 'instance-binding.js']);
  assert.deepEqual(await measure('GpuKernel', '/compute'), compute);

  const animation = await measure('AnimationPlayer');
  assert.ok(animation.includes('animation.js'));
  assert.deepEqual(
    animation.filter((id) => !['animation.js', 'position-owner.js', 'resource.js'].includes(id)),
    [],
  );

  const game = await measure('Game');
  assert.deepEqual(game, [
    'controls.js',
    'game.js',
    'identity.js',
    'progress.js',
    'resource.js',
    'scheduler.js',
  ]);
  for (const key of systems) {
    const selected = await measure('Game+' + key, '', `
      import { Game, ${key} } from '@tide3d/engine';
      globalThis.selected = new Game({ ...globalThis.options, systems: [${key}] });
    `);
    assert.deepEqual(systems.filter((name) => selected.includes(name + '.js')), [key]);
    assert.ok(selected.includes('game.js'));
  }
  // The view index and static proxies can each ship without simulation kits,
  // the other component, Game, or a loader.
  assert.deepEqual(await measure('WorldPartition'), ['partition.js', 'resource.js']);
  assert.deepEqual(await measure('streamPartition'), [
    'partition-stream.js',
    'partition.js',
    'resource.js',
  ]);
  assert.deepEqual(await measure('StaticCluster'), ['hlod.js', 'resource.js', 'scatter.js']);
  assert.deepEqual(await measure('Goals'), ['goals.js']);
  assert.deepEqual(await measure('Inventory'), ['inventory.js']);
  assert.deepEqual(await measure('addPickup'), ['pickup.js']);
  assert.deepEqual(await measure('addNPC'), ['navigator.js', 'npc.js']);

  // A kit may depend on other helpers, but must not pull in sibling kits.
  for (const [symbol, expected] of [
    ['Delivery', ['delivery']],
    ['addTrade', ['components', 'shipping', 'trade']],
    ['addSettlement', ['components', 'settlement']],
    ['addLogistics', ['components', 'logistics', 'shipping']],
    ['addBuildSite', ['building', 'components']],
    ['addRPG', ['components', 'rpg']],
    ['huntQuest', ['encounter', 'hunt']],
    ['NetworkFlow', ['network', 'network-regions']],
    ['GpuNetworkFlow', ['gpu-network', 'kernels/lanes', 'network', 'network-regions']],
  ]) {
    const modules = await measure(symbol, '/kits');
    assert.deepEqual(
      modules.filter((id) => kitFiles.has(id)),
      expected.map((name) => name + '.js').sort(),
      symbol,
    );
    if (symbol === 'GpuNetworkFlow') assert.ok(modules.includes('gpu-kernel.js'));
  }

  const mounted = await measure('Game+levels+addSettlement', '/kits', `
    import { Game, levels } from '@tide3d/engine';
    import { addSettlement } from '@tide3d/engine/kits';
    const game = new Game({ ...globalThis.options, systems: [levels] });
    game.levels.add('port', level => { addSettlement(level, 'dock'); }).go('port');
    game.start();
  `);
  assert.ok(mounted.includes('game.js'));
  assert.deepEqual(systems.filter((name) => mounted.includes(name + '.js')), ['levels']);
  assert.deepEqual(mounted.filter((id) => kitFiles.has(id)), ['components.js', 'settlement.js']);
});
