// Local compatibility entry for the upstream game. The stage, car, input,
// fixed-step physics, timer, recorder and camera are the original modules.
import { Engine, type EngineRenderState } from '@/game/Engine';
import { TrackSpline } from '@/game/track/TrackSpline';
import { getStageDef } from '@/game/track/stages';
import { GameRenderer } from '@/game/renderer/GameRenderer';
import { CAR_DEFS, DEFAULT_CAR_ID } from '@/game/vehicle/cars';
import { Scene, Color, PerspectiveCamera, PointIndex2D, type WebGLRenderer } from 'three';
import { GameSession } from '@tide3d/engine';
import { installDocument } from '../native/document.js';
import { connectHillIndex } from './hill-index.mjs';
import { createRaceAudio } from './race-audio.js';
import { createRaceUI } from './race-ui.js';

const root = globalThis as any;
installDocument('<html><body><canvas></canvas></body></html>');
const native = root.__tideHost.native;
root.__tideHost.game = true;
// The deterministic replay clock only moves between frames. A live terrain
// builder also needs to measure elapsed time *inside* each work slice.
if (native) performance.now = root.__native.clock;
const clock = () => performance.now();
const canvas = document.querySelector('canvas')!;
function sizeCanvas() {
  if (!native) return;
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  canvas.style.width = innerWidth + 'px';
  canvas.style.height = innerHeight + 'px';
}
sizeCanvas();
addEventListener('resize', sizeCanvas);

const stage = getStageDef('borbera-sprint');
const car = CAR_DEFS[DEFAULT_CAR_ID];
const spline = new TrackSpline(stage);
const route = spline.getAllSamples();
const finish = stage.checkpoints.at(-1)!;
const engine = new Engine(car.id);
engine.setSpline(spline);
const view = new GameRenderer(canvas, car, 0, spline);
// The pinned game owns its renderer. Only this adapter needs the instance
// to composite the menus with the game's own camera, including post-resize.
const renderer = (view as unknown as { renderer: WebGLRenderer }).renderer;
const sound = createRaceAudio(engine);
const ui = createRaceUI();
const store = root.__tideStorage;
const key = 'hill.v1.' + stage.id + '.' + car.id;
function read(slot: string) {
  try {
    return store?.getItem(key + slot);
  } catch {
    return null;
  }
}
function write(slot: string, value: number) {
  try {
    store?.setItem(key + slot, String(value));
  } catch {
    /* Session-only storage. */
  }
}
let best = Number(read('.best'));
if (!Number.isFinite(best) || best < 0) best = 0;
let muted = read('.mute') === '1';
let progress = 0,
  failure = '',
  audioReady = false;
let state: EngineRenderState = engine.update(0);
let starts = 0,
  finishes = 0;
let lastResult: { seconds: number; splits: number[] } | null = null;
const index = { mode: '1', path: 'original', nearest: 0, radius: 0, candidates: 0 };
if (native)
  root.__hillIndex = (original, samples, hit) =>
    connectHillIndex(original, samples, hit, PointIndex2D, index);

function send(code: string, down: boolean) {
  if (native) root.__keyboard(code, down);
  else window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
}
// A test-only bundle installs the optional instrumented keyboard driver.
const test = root.__raceTest?.(engine, spline, send);
const held = new Set<string>();
function release() {
  test?.release();
  for (const code of held) send(code, false);
  held.clear();
}
const session = new GameSession({
  onChange(phase) {
    if (phase !== 'playing') release();
    if (phase === 'paused') sound.update(model());
  },
});

function model() {
  const timer = engine.timer;
  const counting = timer.state.startsWith('countdown_');
  const phase = failure
    ? 'error'
    : session.playing
      ? counting
        ? 'countdown'
        : 'racing'
      : session.phase;
  return {
    phase,
    route,
    stage: stage.name,
    car: car.name,
    state,
    muted,
    audioReady,
    best,
    progress:
      session.phase === 'loading'
        ? progress
        : phase === 'finished'
          ? 1
          : Math.max(0, state.currentS / finish),
    speed: state.speedKmh,
    rpm: state.rpm,
    gear: state.gear,
    time: timer.getTotalTimeSeconds(),
    penalty: timer.totalPenaltySeconds,
    countdown: counting ? Number(timer.state.at(-1)) : 0,
    splits: timer.splits.length,
    totalSplits: stage.checkpoints.length,
    message: failure
      ? 'RELOAD TO RETRY'
      : progress < 0.04
        ? 'BUILDING ROAD'
        : progress < 0.98
          ? 'SHAPING TERRAIN'
          : 'PREPARING MATERIALS',
  };
}

engine.onFinish((seconds, splits) => {
  if (!session.finish()) return;
  finishes++;
  lastResult = { seconds, splits: splits.map((s) => s.timeSeconds) };
  if (!best || seconds < best) {
    best = seconds;
    if (!test) write('.best', best);
  }
});

function action(name: string) {
  if (name === 'mute') {
    muted = !muted;
    if (!test) write('.mute', Number(muted));
    if (!muted) sound.unlock();
  } else if (name === 'pause') {
    session.pause();
  } else if (name === 'resume') {
    if (session.resume()) sound.unlock();
  } else if (name === 'menu') {
    if (session.menu()) {
      engine.resetToStart();
      state = engine.update(0);
    }
  } else if ((name === 'start' && session.start()) || (name === 'restart' && session.restart())) {
    release();
    starts++;
    sound.unlock();
    engine.startCountdown();
    state = engine.update(0);
    test?.start();
  }
  audioReady = sound.update(model());
}

const driveKeys = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'KeyH',
  'KeyB',
]);
addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (driveKeys.has(e.code)) {
    held.add(e.code);
    e.preventDefault();
    return;
  }
  switch (e.code) {
    case 'Enter':
    case 'NumpadEnter':
      action(session.phase === 'paused' ? 'resume' : 'start');
      break;
    case 'KeyP':
      action(session.phase === 'paused' ? 'resume' : 'pause');
      break;
    case 'KeyR':
      action('restart');
      break;
    case 'KeyM':
      action('mute');
      break;
    case 'Backspace':
      action('menu');
      break;
    default:
      return;
  }
  e.preventDefault();
});
addEventListener('keyup', (e) => held.delete(e.code));
addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const hit = ui.hit((e.clientX - left) / width, (e.clientY - top) / height);
  if (hit) {
    e.preventDefault();
    action(hit);
  }
});

const render = renderer.render.bind(renderer);
renderer.render = (scene, camera) => {
  const data = model();
  data.audioReady = audioReady = sound.update(data);
  ui.update(data);
  const detach = ui.attach(renderer.overlayRoot ?? scene, camera);
  try {
    render(scene, camera);
  } finally {
    detach();
  }
  test?.present(data, {
    starts,
    finishes,
    lastResult,
    index: index.path,
    audio: sound.stats,
    failure,
  });
};

// No rendering or timing substitutions in normal play. Keep the original
// renderer and camera loop alive while a pause freezes the physics clock.
function advance(delta: number) {
  test?.beforeFrame();
  if (session.playing) state = test ? test.advance(delta) : engine.update(delta);
  return state;
}
const loading = new Scene();
loading.background = new Color(0x172639);
const lens = new PerspectiveCamera(55, 1.6, 0.5, 100);
function paintLoading() {
  if (session.phase !== 'loading') return;
  lens.aspect = canvas.clientWidth / canvas.clientHeight;
  lens.updateProjectionMatrix();
  renderer.render(loading, lens);
  requestAnimationFrame(paintLoading);
}
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
async function load() {
  await renderer.ready;
  requestAnimationFrame(paintLoading);
  await frame();
  try {
    let nextPaint = clock();
    await view.rebuildTrackAsync(
      spline,
      async () => {
        if (!native || clock() >= nextPaint) {
          await frame();
          nextPaint = clock() + 24;
        }
      },
      (n) => {
        progress = n;
      },
    );
    session.ready();
    view.start({ update: advance } as Engine);
  } catch (error) {
    failure = String(error);
    if (!native) console.warn(error);
  } finally {
    delete root.__hillIndex;
  }
}
addEventListener('pagehide', (event) => {
  if (event.persisted) {
    session.pause();
    return;
  }
  session.dispose();
  view.stop();
  sound.dispose();
  engine.destroy();
  ui.dispose();
  view.destroy();
});
void load();
