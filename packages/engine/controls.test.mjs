// Native host event adapter and browser-like canvas events, with the actual
// Wasm simulation. No window, GPU, device or real-time clock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { Scene, PerspectiveCamera } from '../../target/tide3d-three/index.js';
import { initSync, Simulation } from '../../target/tide3d-three/backend.js';

initSync({
  module: readFileSync(new URL('../../target/tide3d-three/backend_bg.wasm', import.meta.url)),
});
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@tide3d/three') return next(name, context);
    return {
      url: new URL('../../target/tide3d-three/index.js', import.meta.url).href,
      shortCircuit: true,
    };
  },
});
const { Game, levels: levelsSystem, audio: audioSystem, ui: uiSystem, GamePanel } = await import('./index.js');
hooks.deregister();

const hostScript = readFileSync(new URL('../native-js/src/host.js', import.meta.url), 'utf8');
function setup(t, native = true, options = {}) {
  const bridge = { __native: { stopSounds() {} } };
  runInNewContext(hostScript, bridge);
  const { document, addEventListener, removeEventListener, __tideHost } = bridge;
  Object.assign(__tideHost, { native, createSimulation: () => new Simulation() });
  for (const [key, value] of Object.entries({
    document,
    addEventListener,
    removeEventListener,
    __tideHost,
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 20, top: 10, width: 400, height: 200 });
  const game = new Game({
    systems: [levelsSystem, audioSystem, uiSystem],
    scene: new Scene(),
    camera: new PerspectiveCamera(),
    renderer: { domElement: canvas, setAnimationLoop() {} },
    touch: true,
    panelInput: true,
    look: true,
    keys: { KeyF: 'attack', KeyW: 'up' },
    ...options,
  }).start();
  return { game, canvas, ...bridge };
}

const controls = () =>
  new GamePanel(8, 4).button('attack', 0, 0, 8, 4, { hold: true }).button('jump', 4, 0, 4, 2);
const bounds = { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };

test('native panel buttons and scene pointers keep their original contact through release', (t) => {
  const { game, __touch: send, __resize: resize, addEventListener } = setup(t, true, {
    touch: false,
    look: false,
  });
  resize(800, 400);
  game.ui.mount(controls(), bounds);
  const edges = [];
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    addEventListener(type, (e) => edges.push([type, e.pointerId, e.clientX, e.clientY]));
  }
  send(1, 'start', 0.25, 0.25);
  send(1, 'start', 0.25, 0.25);
  send(2, 'start', 0.625, 0.875);
  send(1, 'move', 0.625, 0.875);
  send(2, 'move', 0.25, 0.25);
  game.step();
  assert.equal(game.input.held('attack'), true);
  send(1, 'end', 0.625, 0.875);
  send(2, 'end', 0.25, 0.25);
  send(1, 'start', 0.75, 0.25);
  send(1, 'cancel', 0.75, 0.25);
  game.step();
  assert.equal(game.input.held('attack'), false);
  assert.deepEqual(edges, [
    ['pointerdown', 1, 200, 100],
    ['pointermove', 1, 500, 350],
    ['pointerup', 1, 500, 350],
    ['pointerdown', 1, 600, 100],
    ['pointercancel', 1, 600, 100],
  ]);
  game.stop();
});

test('pressed preserves taps across both tick phases and clears on every catch-up step', (t) => {
  const { game } = setup(t);
  const { input } = game;
  const before = [];
  const after = [];
  const edges = [];
  function read() {
    const left = input.pressed('left');
    assert.equal(input.pressed('left'), left);
    return [left, input.held('left'), input.pressed('right'), input.held('right')];
  }
  input.on('left', ({ tick }) => edges.push([tick, 'down', input.pressed('left')]));
  input.onRelease('left', ({ tick }) => edges.push([tick, 'up', input.pressed('left')]));
  game.onTick(() => before.push(read()));
  game.afterPhysics(() => after.push(read()));

  input.set('left', true);
  input.set('left', false);
  const replay = [
    { tick: 1, action: 'right', pressed: true },
    { tick: 2, action: 'right', pressed: true },
    { tick: 3, action: 'right', pressed: false },
    { tick: 3, action: 'right', pressed: true },
    { tick: 3, action: 'right', pressed: false },
  ];
  assert.equal(game.advance(1 / 120, replay), 0);
  assert.deepEqual(read(), [false, false, false, false]);
  assert.equal(game.advance(7 / 120), 4);
  assert.deepEqual(before, [
    [true, false, true, true],
    [false, false, false, true],
    [false, false, true, false],
    [false, false, false, false],
  ]);
  assert.deepEqual(after, before);
  assert.deepEqual(edges, [
    [1, 'down', true],
    [1, 'up', true],
  ]);
  game.stop();
});

test('move, look, hold and tap together without duplicate catch-up edges or deltas', (t) => {
  const { game, __touch: send } = setup(t);
  const { input } = game;
  game.ui.mount(controls(), bounds);
  const frames = [],
    events = [];
  input.on('attack', () => events.push('attack'));
  input.onRelease('attack', ({ tick, cancelled }) => events.push([tick, cancelled]));
  input.on('jump', () => events.push('jump'));
  game.onTick(() => {
    const delta = input.look();
    assert.deepEqual(input.look(), delta);
    frames.push([input.axis(), delta, input.held('attack')]);
  });
  send(1, 'start', 0.25, 0.75);
  send(2, 'start', 0.75, 0.25);
  send(3, 'start', 0.75, 0.875);
  send(3, 'start', 0.75, 0.875);
  send(4, 'start', 0.875, 0.625);
  send(4, 'start', 0.875, 0.625);
  send(1, 'move', 0.75, 0.625);
  send(2, 'move', 0.875, 0.5);
  send(3, 'move', 0.125, 0.125);
  assert.equal(game.advance(1 / 120), 0);
  assert.deepEqual(input.look(), [0, 0]);
  assert.equal(input.held('attack'), false);
  send(2, 'move', 0.375, 0.375);
  assert.equal(game.advance(5 / 120), 3);
  const direction = [Math.SQRT1_2, -Math.SQRT1_2];
  assert.deepEqual(frames, [
    [direction, [-0.375, 0.125], true],
    [direction, [0, 0], true],
    [direction, [0, 0], true],
  ]);
  assert.equal(input.held('jump'), false);
  assert.equal(input.held('interact'), false);
  assert.deepEqual(events, ['attack', 'jump']);
  send(2, 'end', 0.5, 0.375);
  send(1, 'cancel');
  send(3, 'end', 0.125, 0.125);
  send(4, 'end', 0.875, 0.625);
  game.step();
  assert.deepEqual(frames.at(-1), [[0, 0], [0.125, 0], false]);
  assert.deepEqual(events, ['attack', 'jump', [4, false]]);
  game.stop();
});

test('only the last keyboard, script or pointer source releases an action', (t) => {
  const { game, __touch: send, __keyboard: key } = setup(t);
  game.ui.mount(controls(), bounds);
  const log = [];
  game.input.on('attack', ({ tick }) => log.push(tick));
  game.input.onRelease('attack', (e) => log.push(e));
  send(1, 'start', 0.625, 0.875);
  send(2, 'start', 0.625, 0.875);
  key('KeyF', true);
  key('KeyF', true);
  game.step();
  send(1, 'cancel');
  key('KeyF', false);
  game.step();
  assert.ok(game.input.held('attack'));
  game.input.set('attack', true);
  send(2, 'end');
  game.step();
  assert.ok(game.input.held('attack'));
  assert.equal(game.input.pressed('attack'), false);
  game.input.set('attack', false);
  game.step();
  send(3, 'start', 0.625, 0.875);
  send(3, 'cancel');
  game.step();
  assert.deepEqual(log, [
    1,
    { tick: 4, action: 'attack', pressed: false, cancelled: false },
    5,
    { tick: 5, action: 'attack', pressed: false, cancelled: true },
  ]);
  game.stop();
});

test('desktop mouse drag, final coalesced move, cursor exit, focus loss and stop/start', (t) => {
  const {
    game,
    __keyboard: key,
    __pointer: move,
    __pointerButton: button,
    __pointerCancel: cancel,
    __blur: blur,
    __touch: send,
  } = setup(t);
  game.ui.mount(controls(), bounds);
  const log = [];
  game.input.onRelease('attack', ({ cancelled }) => log.push(cancelled));
  key('KeyW', true);
  button(70, 110, true);
  move(170, 60);
  game.step();
  assert.deepEqual(game.input.look(), [0.25, -0.25]);
  assert.deepEqual(game.input.axis(), [0, -1]);
  button(220, 60, false);
  move(300, 100);
  game.step();
  assert.deepEqual(game.input.look(), [0.125, 0]);
  button(300, 190, true);
  move(100, 10);
  game.step();
  assert.deepEqual(game.input.look(), [0, 0]);
  assert.ok(game.input.held('attack'));
  cancel(20, 10);
  game.step();
  assert.deepEqual(log, [true]);
  send(3, 'start', 0.75, 0.875);
  send(4, 'start', 0.75, 0.25);
  game.step();
  key('ArrowLeft', true);
  send(4, 'move', 0.875, 0.125);
  blur();
  send(4, 'move', 0.125, 0.125);
  game.step();
  assert.deepEqual(game.input.axis(), [0, 0]);
  assert.deepEqual(game.input.look(), [0, 0]);
  assert.equal(game.input.held('attack'), false);
  assert.deepEqual(log, [true, true]);
  key('KeyW', true);
  game.step();
  key('KeyF', true);
  game.stop();
  game.start().start();
  game.step();
  assert.deepEqual(game.input.axis(), [0, 0]);
  assert.equal(game.input.held('attack'), false);
  game.stop();
});

test('Web pointer capture, duplicate bubbling, cancellation and hidden pages', (t) => {
  const { game, canvas, document, __keyboard: key } = setup(t, false);
  game.ui.mount(controls(), bounds);
  const captured = [];
  const log = [];
  game.input.on('jump', () => log.push('jump'));
  game.input.onRelease('attack', (event) => log.push(event.cancelled));
  canvas.setPointerCapture = (id) => captured.push(id);
  const dispatch = (type, pointerId, clientX, clientY) => {
    const event = { type, pointerId, clientX, clientY, button: 0, target: canvas };
    canvas.dispatchEvent(event);
    windowListeners[type]?.(event);
  };
  const windowListeners = {};
  // Bridge window dispatch is private. Exercise the same coordinates through
  // both event targets via the registered window handlers.
  game.stop();
  const add = globalThis.addEventListener;
  globalThis.addEventListener = (type, fn) => {
    windowListeners[type] = fn;
    add(type, fn);
  };
  game.start();
  dispatch('pointerdown', 1, 320, 170);
  dispatch('pointerdown', 2, 370, 135);
  dispatch('pointerdown', 3, 320, 35);
  dispatch('pointermove', 3, 370, 60);
  game.step();
  assert.deepEqual(captured, [1, 2, 3]);
  assert.deepEqual(game.input.look(), [0.125, 0.125]);
  assert.deepEqual(log, ['jump']);
  dispatch('lostpointercapture', 1);
  dispatch('pointercancel', 1);
  key('ArrowRight', true);
  game.step();
  assert.deepEqual(log, ['jump', true]);
  document.hidden = true;
  document.dispatchEvent({ type: 'visibilitychange' });
  dispatch('pointermove', 3, 170, 110);
  game.step();
  assert.deepEqual(game.input.axis(), [0, 0]);
  assert.deepEqual(game.input.look(), [0, 0]);
  document.hidden = false;
  dispatch('pointerdown', 4, 320, 170);
  game.step();
  windowListeners.pagehide();
  game.step();
  assert.equal(game.input.held('attack'), false);
  assert.deepEqual(log, ['jump', true, true]);
  game.stop();
});

test('retired panel edges and subscribers cannot reach a replacement level', (t) => {
  const { game, __touch: send } = setup(t);
  const panels = [],
    log = [];
  game.levels.add('run', (level) => {
    const panel = controls();
    const id = panels.push(panel);
    level.mount(panel, bounds);
    level.onInput('attack', () => log.push('down' + id));
    level.onRelease('attack', () => log.push('up' + id));
    level.onInput('jump', () => game.levels.go('run'));
  });
  game.levels.go('run');
  for (let i = 0; i < 10; i++) {
    send(1, 'start', 0.625, 0.875);
    game.step();
    assert.ok(game.input.held('attack'));
    send(2, 'start', 0.875, 0.625);
    send(2, 'end');
    send(3, 'start', 0.625, 0.875);
    game.step();
    assert.equal(game.input.held('attack'), false);
    send(1, 'end');
    send(3, 'end');
    game.step();
    assert.equal(log.length, i + 1);
    assert.equal(log.at(-1), 'down' + (i + 1));
    assert.throws(() => panels[i].overlay(game.scene, game.camera), /disposed/);
  }
  send(1, 'start', 0.625, 0.875);
  send(1, 'end');
  game.step();
  assert.deepEqual(log.slice(-2), ['down11', 'up11']);
  game.levels.clear();
  assert.equal(game.ui.hit(0.75, 0.875), null);
  game.stop();
});

test('same-name WAV scopes roll back and stop exactly their own voices', (t) => {
  const { game, __tideHost: host } = setup(t);
  const log = [];
  host.decodeSample = ([id]) => {
    const play = (volume) => log.push([id, volume]);
    play.stop = () => log.push('stop' + id);
    return play;
  };
  const wav = (id) => new Uint8Array([id]);
  game.audio.load('wave', wav(0));
  let id = 0,
    stale;
  game.levels.add('run', (level) => {
    stale = level;
    level.sound('wave', wav(++id), { volume: 0.5 });
    level.mount(controls(), bounds);
  });
  game.levels.add('broken', (level) => {
    level.sound('wave', wav(9));
    level.mount(new GamePanel(1, 1).button('abort', 0, 0, 1, 1));
    game.audio.play('wave');
    throw Error('broken level');
  });
  game.levels.go('run');
  assert.throws(() => game.levels.go('broken'), /broken level/);
  assert.equal(game.ui.hit(0.625, 0.875), 'attack');
  game.audio.play('wave');
  game.levels.go('run');
  game.audio.playAt('wave', [0, 0, 0]);
  game.levels.clear();
  game.audio.play('wave');
  assert.deepEqual(log, [[9, 1], 'stop9', [1, 0.5], 'stop1', [2, 0.5], 'stop2', [0, 1]]);
  assert.throws(() => stale.sound('wave', wav(3)), /Inactive/);
  assert.throws(() => stale.mount(controls()), /Inactive/);
  assert.throws(() => stale.onRelease('wave', () => {}), /Inactive/);
  game.stop();
});

test('anchored holds survive a projection change and an interruption clears stale page input', (t) => {
  const { game, canvas, document, __keyboard: key, __blur: blur } = setup(t, false);
  const log = [];
  const panel = new GamePanel(80, 40).button('attack', 0, 0, 80, 40, { hold: true });
  game.ui.mount(panel, { anchor: 'bottom-right', width: 0.25, margin: 0.04 });
  game.input.on('attack', () => log.push('down'));
  game.input.onRelease('attack', ({ cancelled }) => log.push(cancelled ? 'abort' : 'up'));
  const draw = (aspect) => {
    game.camera.aspect = aspect;
    game.camera.updateProjectionMatrix();
    game.ui.overlay(game.scene, game.camera)();
  };
  const pointer = (type, x, y) =>
    canvas.dispatchEvent({
      type,
      target: canvas,
      pointerId: 5,
      clientX: 20 + x * 400,
      clientY: 10 + y * 200,
      button: 0,
    });
  draw(2);
  pointer('pointerdown', 0.85, 0.8);
  game.step();
  assert.equal(game.input.held('attack'), true);
  draw(0.5);
  assert.equal(game.ui.hit(0.85, 0.8), null);
  assert.equal(game.input.held('attack'), true);
  key('KeyW', true);
  game.step();
  document.hidden = true;
  blur();
  document.dispatchEvent({ type: 'visibilitychange' });
  key('ArrowRight', true);
  pointer('pointerdown', 0.85, 0.95);
  game.step();
  assert.deepEqual(game.input.axis(), [0, 0]);
  assert.equal(game.input.held('attack'), false);
  assert.deepEqual(log, ['down', 'abort']);
  document.hidden = false;
  document.dispatchEvent({ type: 'visibilitychange' });
  pointer('pointerup', 0.85, 0.95);
  pointer('pointerdown', 0.85, 0.95);
  game.step();
  pointer('pointerup', 0.25, 0.3);
  game.step();
  assert.deepEqual(log, ['down', 'abort', 'down', 'up']);
  game.stop();
  game.ui.clear();
  panel.dispose();
});

test('the last step observer belongs to its component and level', (t) => {
  const { game } = setup(t);
  const seen = [];
  game.levels.add('assembly', (level) => {
    const read = ({ tick }) => seen.push(tick);
    const release = level.afterStep(read);
    level.use('preview', (scope) => {
      scope.afterStep(read);
      scope.afterPhysics(({ tick }) => {
        if (tick === 2) scope.dispose();
      });
    });
    level.onTick(({tick}) => { if (tick === 3) release(); });
  });
  game.levels.go('assembly');
  game.advance(3 / 60);
  game.levels.clear();
  game.step();
  assert.deepEqual(seen, [1, 1, 2]);
});

test('a detached host callback cannot affect a restarted game', (t) => {
  const { game, __tideHost: host } = setup(t);
  const send = host.touch;
  game.stop();
  game.start();
  assert.notEqual(host.touch, send);
  send(12, 'start', 0.8, 0.4);
  send(12, 'move', 0.7, 0.6);
  game.step();
  assert.deepEqual(game.input.look(), [0, 0]);
  game.stop();
});

test('a ready callback must settle synchronously even in a game without physics', (t) => {
  const { game } = setup(t);
  game.levels.add('test', (level) => {
    level.onReady(async () => { throw Error('late ready'); });
  });
  game.levels.go('test');
  assert.throws(() => game.step(), /synchronous ready/);
  assert.equal(game.tick, 1);
  game.step();
  assert.equal(game.tick, 2);
  game.stop();
});
