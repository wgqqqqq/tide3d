import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, context, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    if (name === './backend.js')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default function init(){};export const connect=c=>c.backend',
      };
    return next(name, context);
  },
});
globalThis.__tideHost = { native: true };
const T = await import('./index.js');
const chain = Symbol.for('tide3d.renderPasses');

async function create(backend) {
  const canvas = { width: 64, height: 64, backend };
  const renderer = new T.WebGLRenderer({ canvas });
  await renderer.ready;
  return renderer;
}

test('nested effects share a submit boundary and an exception restores immediate mode', async () => {
  const calls = [];
  let grouped = false;
  const renderer = await create({
    group_passes(enabled) {
      const prior = grouped;
      calls.push(enabled);
      grouped = enabled;
      return prior;
    },
    free() {},
  });
  const inner = { render: (r, scene, camera) => [r === renderer, scene, camera] };
  const outer = {
    render(r, scene, camera) {
      assert.deepEqual(r[chain](inner, scene, camera), [true, 3, 7]);
      assert.equal(grouped, true);
      throw Error('aborted pass');
    },
  };
  assert.throws(() => renderer[chain](outer, 3, 7), /aborted pass/);
  assert.deepEqual(calls, [true, true, false]);
  assert.equal(grouped, false);
  renderer.dispose();
});

test('a disposed renderer closes a pending group before freeing its device exactly once', async () => {
  const order = [];
  const renderer = await create({
    group_passes(enable) { order.push(enable); return false; },
    free() { order.push('free'); },
  });
  renderer[chain]({ render(r) { r.dispose(); } });
  assert.deepEqual(order, [true, false, 'free']);
});

test('backends with host-owned submissions keep their original render contract', async () => {
  const renderer = await create({ free() {} });
  assert.equal(renderer[chain]({ render: (r) => r }), renderer);
  renderer.dispose();
});
