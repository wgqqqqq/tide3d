import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hook = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
    };
  },
});

const { openAssetPack } = await import('./asset-pack.js');

function createProvider(files) {
  const stats = Object.create(null);
  const rec = (id) => (stats[id] ??= { requests: 0, bytesRead: 0, failures: 0, lastError: null });
  const manifest = {
    version: 1,
    entries: Object.entries(files).map(([id, info]) => ({
      id,
      path: `assets/${id}`,
      version: info.version ?? 'a'.repeat(64),
      bytes: info.bytes.byteLength,
      kind: info.kind ?? 'binary',
      deps: info.deps ?? [],
    })),
  };
  return {
    files,
    manifest,
    stats: () => JSON.parse(JSON.stringify(stats)),
    async read(id) {
      const r = rec(id);
      r.requests++;
      const item = files[id];
      if (!item || item.missing) {
        const msg = `TIDE_ASSET_MISSING ${id}: removed`;
        r.failures++;
        r.lastError = msg;
        throw new Error(msg);
      }
      r.bytesRead += item.bytes.byteLength;
      r.lastError = null;
      return item.bytes;
    },
  };
}

test('AssetPack reads on demand, skips cancelled requests, and recovers missing files', async () => {
  const provider = createProvider({
    'west-glb': { bytes: new Uint8Array([1, 2, 3, 4]) },
    'east-glb': { bytes: new Uint8Array([5, 6, 7, 8, 9]), missing: true },
  });
  const pack = openAssetPack(provider);
  assert.ok(pack);
  assert.equal(pack.has('west-glb'), true);

  // Cancelled request before read must never touch provider.
  await assert.rejects(
    () => pack.readBytes('east-glb', { cancelled: true }),
    (err) => err.name === 'AbortError',
  );
  assert.equal(provider.stats()['east-glb'], undefined);

  // West reads cleanly while east stays untouched.
  const west = await pack.readBytes('west-glb');
  assert.deepEqual([...west], [1, 2, 3, 4]);
  assert.equal(provider.stats()['west-glb'].requests, 1);
  assert.equal(provider.stats()['east-glb'], undefined);

  // Missing east reports deterministic TIDE_ASSET_MISSING id.
  await assert.rejects(() => pack.readBytes('east-glb'), /TIDE_ASSET_MISSING east-glb/);
  assert.equal(provider.stats()['east-glb'].failures, 1);

  // Restore east and retry.
  provider.files['east-glb'].missing = false;
  const east = await pack.readBytes('east-glb');
  assert.deepEqual([...east], [5, 6, 7, 8, 9]);
  assert.equal(provider.stats()['east-glb'].requests, 2);
  assert.equal(provider.stats()['east-glb'].bytesRead, 5);
  pack.dispose();
});

test.after(() => hook.deregister());
