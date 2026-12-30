// No renderer, physics host or UI. Exercise the same driver as Game.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FixedStepScheduler, hz, cameraStep } from './scheduler.js';
import { Input, attachControls } from './controls.js';

function setup(driver = {}) {
  let input;
  const commits = [];
  const scheduler = new FixedStepScheduler({
    enqueue: (tick, events) => input.enqueue(tick, events),
    consume: (tick) => input.consume(tick),
    sync() {},
    submit: (tick) => {
      commits.push(tick);
    },
    ready() {},
    dispatch() {},
    ...driver,
  });
  input = new Input(scheduler);
  return { scheduler, commits, input: input.api };
}

test('phases follow dependencies, regardless of the order of subscriptions', () => {
  const seen = [];
  let clock;
  const { scheduler, input } = setup({
    sync: () => seen.push('sync'),
    submit: (tick) => {
      assert.equal(clock.tick, tick);
      seen.push('commit' + tick);
      return ['contact'];
    },
    ready: () => seen.push('ready'),
    dispatch: (batch) => seen.push(...batch),
  });
  clock = scheduler;
  clock.afterStep(() => seen.push('view'));
  clock[cameraStep](() => seen.push('camera'));
  clock.afterPhysics(() => seen.push('ik'));
  clock.onAnimation(() => seen.push('animation'));
  clock.onTick(({ tick, delta }) => {
    assert.equal(tick, 1);
    assert.equal(delta, 1 / hz);
    seen.push('logic');
  });
  input.on('go', () => {
    seen.push('input');
    clock.onTick(() => seen.push('new level'));
  });
  assert.equal(clock.start(), true);
  assert.equal(clock.start(), false);
  assert.deepEqual(seen, ['commit0', 'ready']);
  seen.length = 0;
  input.set('go', true);
  clock.step();
  assert.deepEqual(seen, [
    'sync',
    'input',
    'logic',
    'new level',
    'commit1',
    'ready',
    'contact',
    'animation',
    'sync',
    'ik',
    'camera',
    'view',
  ]);
});

test('matching Rust FixedClock keeps signed drift and discards excess stall time', () => {
  const { scheduler, commits } = setup();
  assert.equal(hz, 60);
  assert.throws(() => scheduler.step(), /after start/);
  assert.throws(() => scheduler.advance(1 / 120), /after start/);
  scheduler.start();
  assert.deepEqual(
    Array.from({ length: 5 }, () => scheduler.advance(1 / 50)),
    [1, 1, 1, 1, 2],
  );
  assert.equal(scheduler.advance(1 / 120), 0);
  assert.equal(scheduler.advance(2), 6);
  assert.equal(scheduler.advance(1 / 120), 1);
  for (const n of [-1, NaN, Infinity]) assert.throws(() => scheduler.advance(n), RangeError);
  assert.deepEqual(
    commits,
    Array.from({ length: 14 }, (_, i) => i),
  );
});

test('catch-up takes fresh listeners each tick and cancels even a snapshotted phase', () => {
  const { scheduler, commits } = setup();
  const seen = [];
  for (const phase of ['onTick', 'onAnimation', 'afterPhysics', cameraStep, 'afterStep']) {
    const capture = ({ tick }) => seen.push(tick);
    const first = scheduler[phase](capture);
    const controller = scheduler.onTick(() => {
      first();
      controller();
      scheduler[phase](capture);
    });
  }
  scheduler.start();
  assert.equal(scheduler.advance(2 / hz), 2);
  assert.deepEqual(commits, [0, 1, 2]);
  assert.deepEqual(seen, [1, 2, 2, 2, 2, 2]);
});

test('stop inside a tick interrupts catch-up; disposal revokes all subscriptions', () => {
  const { scheduler, commits } = setup();
  const seen = [];
  scheduler.onTick(({ tick }) => {
    if (tick === 1) scheduler.reset();
    if (tick === 2) scheduler.dispose();
  });
  const cancel = scheduler.afterStep(({ tick }) => seen.push(tick));
  scheduler.start();
  assert.equal(scheduler.advance(4.5 / hz), 1);
  assert.equal(scheduler.advance(0.5 / hz), 0);
  assert.equal(scheduler.advance(2 / hz), 0);
  assert.equal(scheduler.tick, 1);
  assert.deepEqual(commits, [0, 1]);
  assert.deepEqual(seen, [1]);
  cancel();
  scheduler.dispose();
  assert.throws(() => scheduler.onTick(() => {}), /disposed/);
  assert.throws(() => scheduler.advance(0), /disposed/);
  assert.throws(() => scheduler.step(), /disposed/);
  assert.throws(() => scheduler.start(), /disposed/);
});

test('a failed pre-commit step neither skips a Rust tick nor replays arbitrary writes', () => {
  for (const phase of ['consume', 'sync', 'submit', 'logic']) {
    let attempts = 0;
    function fail() {
      attempts++;
      throw Error('failed ' + phase);
    }
    const { scheduler } = setup(
      phase === 'logic'
        ? {}
        : {
            [phase]: (tick) => {
              if (tick !== 0) fail();
            },
          },
    );
    if (phase === 'logic') scheduler.onTick(fail);
    scheduler.start();
    assert.throws(() => scheduler.advance(3 / hz), new RegExp('failed ' + phase));
    assert.equal(scheduler.tick, 0);
    assert.throws(() => scheduler.step(), /TIDE_STEP_FAILED/);
    assert.throws(() => scheduler.start(), /TIDE_STEP_FAILED/);
    assert.equal(attempts, 1);
  }
});

test('errors after publication do not repeat tick zero or a later commit', () => {
  let first = true;
  const { scheduler, commits } = setup({
    ready() {
      if (first) {
        first = false;
        throw Error('initial observer');
      }
    },
  });
  assert.throws(() => scheduler.start(), /initial observer/);
  assert.equal(scheduler.start(), false);
  const cancel = scheduler.afterStep(() => {
    cancel();
    assert.throws(() => scheduler.step(), /outside callbacks/);
    assert.throws(() => scheduler.advance(1 / hz), /outside callbacks/);
    assert.throws(() => scheduler.start(), /outside callbacks/);
    throw Error('observer');
  });
  assert.throws(() => scheduler.advance(6 / hz), /observer/);
  assert.equal(scheduler.tick, 1);
  scheduler.step();
  assert.deepEqual(commits, [0, 1, 2]);
});

test('script input is immutable during dispatch and invalid batches have no partial effect', () => {
  const { scheduler, input } = setup();
  scheduler.start();
  assert.equal(input.consume, undefined);
  assert.equal(input.enqueue, undefined);
  assert.ok(Object.isFrozen(input));
  assert.throws(() => input.drag(NaN, 0), TypeError);
  assert.throws(
    () =>
      scheduler.advance(0.5 / hz, [
        { action: 'a', pressed: true },
        { action: 'b', pressed: 1 },
      ]),
    TypeError,
  );
  assert.equal(scheduler.advance(0.5 / hz), 0);
  scheduler.step();
  assert.equal(input.held('a'), false);
  const seen = [];
  const fn = (event) => {
    assert.ok(Object.isFrozen(event));
    seen.push(event.tick);
  };
  let off;
  input.on('a', () => {
    off();
    input.on('a', fn);
  });
  input.on('a', fn);
  off = input.on('a', fn);
  for (let i = 0; i < 2; i++)
    scheduler.step([
      { action: 'a', pressed: true },
      { action: 'a', pressed: false },
    ]);
  assert.deepEqual(seen, [2, 3, 3]);
});

test('disposal during an input edge removes listeners, held keys and future input', () => {
  const input = new Input({ tick: 0 });
  input.api.on('release', () => input.dispose());
  input.api.on('release', () => assert.fail('listener survived teardown'));
  input.api.drag(1, 1);
  input.api.set('release', true);
  input.api.set('another', true);
  input.consume(1);
  assert.deepEqual(input.api.look(), [0, 0]);
  assert.equal(input.api.held('another'), false);
  assert.equal(input.api.pressed('release'), false);
  assert.throws(() => input.api.set('late', true), /disposed/);
  assert.throws(() => input.api.on('late', () => {}), /disposed/);
});

test('pointer and touch controls do not request the optional panel service', () => {
  const input = new Input({ tick: 0 });
  const game = {
    renderer: {},
    get ui() {
      throw Error('no panels');
    },
  };
  for (const options of [{ touch: true }, { look: true }, {}]) {
    const detach = attachControls(game, options, input);
    detach();
  }
  assert.throws(() => attachControls(game, { panelInput: true }, input), /no panels/);
});

test('asynchronous fixed-step and input callbacks are rejected and observed', () => {
  const reject = async () => {
    throw Error('invalid asynchronous work');
  };
  for (const phase of ['logic', 'input']) {
    const { scheduler, input } = setup();
    if (phase === 'logic') scheduler.onTick(reject);
    else input.on('edge', reject);
    scheduler.start();
    input.set('edge', true);
    assert.throws(() => scheduler.step(), /synchronous/);
    assert.throws(() => scheduler.step(), /TIDE_STEP_FAILED/);
  }
});
