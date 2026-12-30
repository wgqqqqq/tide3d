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

// Measure emitted modules, not all parsed imports. The root barrel intentionally
// exposes gameplay and compute together, while plain ESM can skip it entirely.
test('production game bundles keep computation, gameplay and lane shaders independent', async (t) => {
  await mkdir('target', { recursive: true });
  const root = await mkdtemp(resolve('target', 'game imports-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, 'main.ts');
  async function measure(symbol, suffix = '', selected) {
    await writeFile(
      entry,
      selected
        ? `import { Game, ${selected} } from '@tide3d/engine'; globalThis.selected = new Game({ ...globalThis.options, systems: [${selected}] });`
        : `import { ${symbol} } from '@tide3d/engine${suffix}'; globalThis.selected = ${symbol};`,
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
      Object.keys(inputs)
        .filter((id) => id.startsWith('packages/engine/'))
        .sort();
    const output = Object.values(metadata.outputs)[0].inputs;
    for (const file of ['loaders/GLTFLoader.js', 'native/model-loader.js']) {
      const present = Object.entries(output).some(
        ([id, info]) => id.endsWith(file) && info.bytesInOutput > 0,
      );
      assert.equal(present, symbol === 'Game+models', symbol + ' includes ' + file);
    }
    const emitted = engineModules(output).filter((id) => output[id].bytesInOutput > 0);
    // The direct ESM entry should not even load the unused modules.
    if (suffix) assert.deepEqual(engineModules(metadata.inputs), emitted);
    const modules = emitted.map((id) => id.slice('packages/engine/'.length));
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
  const modules = ['levels', 'physics', 'audio', 'ui', 'hud', 'models'];
  for (const key of modules) {
    const selected = await measure('Game+' + key, '', key);
    assert.deepEqual(
      modules.filter((name) => selected.includes(name + '.js')),
      [key],
    );
  }
  assert.deepEqual(
    game.filter((id) =>
      /^(gpu-|kernels\/|components|building|combat|npc|hunt|encounter|inventory|logistics|party|rpg|settlement|squad|trade|world|third-person|goals|pickup)/.test(
        id,
      ),
    ),
    [],
  );

  assert.deepEqual(await measure('Goals'), ['goals.js']);
  assert.deepEqual(await measure('Inventory'), ['inventory.js']);
  assert.deepEqual(await measure('addPickup'), ['pickup.js']);
  const npc = await measure('addNPC');
  assert.ok(npc.includes('npc.js'));
  assert.deepEqual(
    npc.filter((id) => /^(hunt|encounter|rpg|party|trade|settlement)/.test(id)),
    [],
  );

  // Level bindings live in one file. Using one must not retain its siblings.
  for (const [symbol, include] of [
    ['addTrade', 'trade.js'],
    ['addSettlement', 'settlement.js'],
    ['addLogistics', 'logistics.js'],
    ['addBuildSite', 'building.js'],
    ['addRPG', 'rpg.js'],
  ]) {
    const entry = await measure(symbol);
    assert.ok(entry.includes(include), symbol);
    assert.deepEqual(
      entry.filter((id) =>
        /^(trade|settlement|logistics|rpg|building|combat|npc|hunt|party|squad|third-person)\.js$/.test(
          id,
        ),
      ),
      [include],
    );
  }

  const network = await measure('GpuNetworkFlow');
  assert.ok(network.includes('gpu-kernel.js'));
  assert.ok(network.includes('kernels/lanes.js'));
  assert.ok(!network.includes('levels.js'));
});
