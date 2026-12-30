import { bundleGame } from '../../native/game-bundle.mjs';
import { readFileSync as read } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const here = dirname(fileURLToPath(import.meta.url));
export const hosts = ['vanilla', 'sdk', 'web', 'macos'];
export const isGL = (h) => h === 'vanilla' || h === 'sdk';
export function shell(host) {
  if (host === 'vanilla')
    return '<!doctype html><meta charset=utf-8><title>Nightport · three.js + Rapier</title><style>body{margin:0;background:#091d31;display:grid;height:100dvh;place-items:center}canvas{display:block}</style><body><script type=module src="./game.js"></script>';
  return read('tools/three/native/game.html', 'utf8');
}
export async function build(host, count, mode) {
  assert.ok(hosts.includes(host));
  assert.ok(Number.isSafeInteger(count) && count >= 0 && count <= 65536);
  const entry = resolve('examples/nightport/main.ts'),
    pure = host === 'vanilla';
  const plugin = {
    name: 'shipping',
    setup(api) {
      if (pure) {
        api.onResolve({ filter: /^@tide3d\/three$/ }, () => ({
          path: 'entry',
          namespace: 'reference',
        }));
        api.onResolve({ filter: /^shipping-entry$/ }, () => ({ path: entry }));
        api.onResolve({ filter: /^@tide3d\/engine(\/kits)?$/ }, () => ({
          path: resolve(here, 'control.js'),
        }));
      }
      api.onLoad({ filter: /nightport[/\\]main\.ts$/ }, ({ path }) => {
        const input = read(path, 'utf8');
        assert.match(input, /const fleetSize = \d+;/);
        let source = input.replace(/const fleetSize = \d+;/, 'const fleetSize = ' + count + ';');
        // Separate playable variants on one origin. Measurement profiles are isolated.
        if (!mode && count !== 48)
          source = source.replace("'nightport.v2'", "'nightport." + host + '.' + count + ".v2'");
        if (host === 'sdk') source = source.replace("'nightport.v2'", "'nightport.sdk.v2'");
        if (mode)
          source =
            'import { measure } from ' +
            JSON.stringify(resolve(here, 'probe.js')) +
            ';\n' +
            source +
            '\nmeasure({game,scene,camera,fleet,mode:' +
            JSON.stringify(mode) +
            '});';
        return { contents: source, loader: 'ts', resolveDir: dirname(path) };
      });
    },
  };
  return bundleGame(pure ? resolve(here, 'entry.js') : entry, {
    reference: isGL(host),
    standalone: pure,
    plugins: [plugin],
  });
}
