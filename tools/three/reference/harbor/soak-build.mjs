import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { bundleGame } from '../../native/game-bundle.mjs';
import { stageAssetPack } from '../../native/asset-pack.mjs';
import { entry } from './trial.mjs';

const here = import.meta.dirname;
export const packDir = resolve('target/beta-4/mobile/input');

export async function prepare() {
  const plugin = {
    name: 'harbor-soak',
    setup(api) {
      api.onLoad({ filter: /\/tide-harbor\/main\.ts$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        assert.equal(source.trimEnd().endsWith('game.start();'), true);
        return {
          contents:
            source +
            '\nimport {drive} from ' +
            JSON.stringify(join(here, 'soak.js')) +
            '; drive(game);',
          loader: 'ts',
        };
      });
      api.onLoad({ filter: /\/tide-harbor\/dusk\.ts$/ }, async ({ path }) => {
        let contents = await readFile(path, 'utf8');
        const cap = 'Math.min(1, 1280 / size.x, 800 / size.y)';
        const resize = 'composer.setSize(size.x * scale, size.y * scale);';
        const sizes = 'const image = composer.readBuffer;';
        for (const [from, to] of [
          [cap, 'Math.min(1, 720 / Math.min(size.x, size.y))'],
          [resize, 'composer.setSize(Math.round(size.x * scale), Math.round(size.y * scale));'],
          [sizes, sizes + ' globalThis.__harborSize = [image.width, image.height];'],
        ]) {
          assert.equal(contents.split(from).length, 2);
          contents = contents.replace(from, to);
        }
        return { contents, loader: 'ts' };
      });
    },
  };
  const { bundle, buildId, license } = await bundleGame(entry, { plugins: [plugin] });
  await mkdir(packDir, { recursive: true });
  const js = join(packDir, 'game.js');
  await writeFile(js, bundle);
  await writeFile(join(packDir, 'THREE-LICENSE.txt'), license);
  await stageAssetPack(entry, packDir);
  return { js, buildId };
}

export function buildMobile(platform, js, simulator) {
  execFileSync(
    process.execPath,
    ['tools/three/native/mobile-game.mjs', platform, js, ...(simulator ? [] : ['--device-build'])],
    { stdio: 'inherit', env: { ...process.env, TIDE_GAME_TIMELINE: '1' } },
  );
}
