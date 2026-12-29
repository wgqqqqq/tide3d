// Imported only by check-save, before the unmodified game entry. Keep the
// normal Game.start path so that the host keyboard uses the game's bindings.
import { Game } from '@tide3d/engine';

const root = globalThis;
const storage = root.__tideStorage;
if (!storage)
  throw Error('Rebuild the host: cargo build --locked --release -p tide3d-js --bin tide-agent');
if (!root.__tideHost.native || root.__native.render) throw Error('Expected headless QuickJS');
// The logic host decodes samples but has no audio device. Let GameAudio
// use its optional-output path instead of calling unbound native methods.
for (const name of ['playSound', 'stopSounds'])
  if (!root.__native[name]) delete root.__tideHost[name];

let game;
const io = [];
const { getItem, setItem } = storage;
storage.getItem = (key) => {
  const value = getItem(key);
  io.push({ op: 'read', key, tick: game?.tick ?? 0, hit: value != null });
  return value;
};
storage.setItem = (key, value) => {
  setItem(key, value);
  io.push({ op: 'write', key, tick: game?.tick ?? 0 });
};

function observe() {
  const trial = game.scene.userData.trial;
  if (!trial || typeof trial !== 'object' || Array.isArray(trial))
    throw Error('Set scene.userData.trial to a JSON object at startup and after each tick');
  // Freeze values even if the application mutates its observation in place.
  return JSON.parse(
    JSON.stringify(trial, (key, value) => {
      if (typeof value === 'number' && !Number.isFinite(value))
        throw Error('Non-finite trial field ' + key);
      return value;
    }),
  );
}

function run() {
  const initial = observe();
  let held = '';
  for (const { keys, ticks } of root.__tideConfig.input) {
    for (const key of held) if (!keys.includes(key)) root.__keyboard('Key' + key, false);
    for (const key of keys) if (!held.includes(key)) root.__keyboard('Key' + key, true);
    held = keys;
    for (let i = 0; i < ticks; i++) game.step();
  }
  root.__tideReplayProbe = { initial, final: observe(), tick: game.tick, io };
}

root.__tideReplayProbe = null;
const start = Game.prototype.start;
Game.prototype.start = function () {
  const result = start.call(this);
  if (game && game !== this) throw Error('Expected a single Game');
  if (!game) {
    game = this;
    // Let ready handlers registered synchronously after start() finish their
    // synchronous setup before sampling tick zero. This does not await assets.
    game.renderer.ready.then(() => Promise.resolve().then(run));
  }
  return result;
};
