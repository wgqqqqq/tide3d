import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const core = pathToFileURL(
  resolve(process.env.THREE_DIR || '../three.js', 'build/three.core.js'),
).href;
registerHooks({
  resolve(name, ctx, next) {
    if (name === './three.core.js') return { shortCircuit: true, url: core };
    if (name === './backend.js')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default function init(){};export function connect(){}',
      };
    return next(name, ctx);
  },
});
const T = await import('./webgpu.js');

const draw = Symbol.for('tide3d.spriteInstances');
const run = Symbol.for('tide3d.compute');
const source = Symbol.for('tide3d.network.regions');
function system(n = 128) {
  const point = T.instancedArray(n, 'vec3'),
    color = T.instancedArray(n, 'vec3');
  const value = T.uniform(0.4);
  const material = new T.SpriteNodeMaterial();
  material.positionNode = point.toAttribute();
  material.colorNode = T.uv().mul(color.element(T.instanceIndex));
  material.opacityNode = T.shapeCircle();
  material.scaleNode = T.uniform(1);
  const program = T.Fn(() => {
    const p = point.element(T.instanceIndex);
    p.x = T.instanceIndex.mod(3.9);
    p.z = T.instanceIndex.div(3.9);
    T.If(p.y.lessThan(1), () => {
      p.y = value;
    });
    color.element(T.instanceIndex).assign(T.vec3(value, value, value));
  })()
    .compute(n)
    .setName('grid');
  return { point, program, material, value };
}
test('storage draws preserve dispatch order, unsigned index math and live snapshots without re-uploading state', () => {
  const { material, program, value } = system();
  let created = 0,
    submitted = 0,
    released = 0;
  const packets = [];
  const controls = (words) => packets.push(new Float32Array(words.buffer.slice(0)));
  const host = {
    create_kernel(shader, groups, state, data, words) {
      assert.match(shader, /i % u32/);
      assert.match(shader, /i \/ u32/);
      assert.equal(groups, 2);
      assert.equal(state.length, 128 * 4 * 2);
      created++;
      controls(words);
      return {
        submit(...args) {
          assert.deepEqual(args, [5, 2, 128, 1]);
          submitted++;
          return 16;
        },
        controls,
        free() {
          released++;
        },
      };
    },
  };
  const send = () => program[run](host, 1);
  const camera = new T.PerspectiveCamera();
  const mesh = () => material[draw]({ count: 128 }, camera);
  const flush = () => mesh()[source].submit(host, { id: 5 }, 2, { boundInstances: 0 });
  send();
  value.value = 0.75;
  send();
  flush();
  assert.equal(packets[0][3], 2);
  assert.equal(packets[0][16], Math.fround(0.4));
  assert.equal(packets[0][21], 0.75);
  flush();
  assert.equal(packets[1][3], 0);
  assert.equal(created, 1);
  assert.equal(submitted, 2);
  assert.throws(() => mesh()[source].submit({}, { id: 5 }, 2, {}), /another renderer/);
  material.dispose();
  material.dispose();
  assert.equal(released, 1);
  send();
  flush();
  assert.equal(created, 2);
  material.dispose();
  assert.equal(released, 2);
});
test('invalid storage shapes and unsupported indexing fail before dispatch', () => {
  const { program, point, material } = system(4);
  assert.throws(() => point.element(T.float(0)), /per-instance/);
  assert.throws(() => point.element(T.instanceIndex).assign(1), /inside Fn/);
  assert.throws(
    () =>
      T.Fn(() => {
        point.element(T.instanceIndex).x = 1;
      })().compute(8),
    /counts must match/,
  );
  assert.throws(() => program[run]({}, 65), /64 dispatches/);
  material.opacityNode = T.float(0.5);
  assert.throws(() => material[draw]({ count: 4 }, new T.PerspectiveCamera()), /circle coverage/);
  material.dispose();
});
