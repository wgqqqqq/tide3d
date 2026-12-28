// Browser sessions keep the upstream Web Audio synthesizer. In QuickJS,
// route the same engine callbacks through the public Tide3D sound bank.
import { GameAudio } from '../../../packages/engine/audio.js';

function mixMotor(bank, rpm, throttle, sliding, speed) {
  const load = Math.max(0, Math.min(1, throttle));
  const pitch = Math.max(30, Math.min(650, rpm / 20));
  const cutoff = 300 + pitch * 3 + load * 1900;
  const level = 0.055 + load * 0.046;
  const wind = Math.max(0, Math.min(1, (speed - 11) / 42));
  return bank.sustain([
    { wave: 'sawtooth', frequency: pitch, volume: level, cutoff },
    { wave: 'sawtooth', frequency: pitch * 2.016, volume: level * 0.55, cutoff },
    { wave: 'square', frequency: Math.max(20, pitch / 2), volume: level * 0.45, cutoff: 550 },
    { wave: 'noise', frequency: pitch * 1.6, volume: 0.12 + load * 0.28 },
    { wave: 'noise', frequency: 1450, volume: sliding && speed > 5 ? 0.35 : 0 },
    { wave: 'noise', frequency: 620 + wind * 680, volume: wind * 0.2 },
  ]);
}

export function createRaceAudio(engine) {
  const original = engine.audio;
  const native = !!globalThis.__tideHost?.native;
  const bank = native ? new GameAudio() : null;
  bank
    ?.define('tick', { frequency: 480, duration: 0.2 })
    .define('go', { frequency: 960, duration: 0.35 })
    .define('shift', { frequency: 94, endFrequency: 67, duration: 0.09 })
    .define('scrape', { frequency: 165, endFrequency: 48, duration: 0.24, volume: 0.18 });
  const events = {};
  let unlocked = false,
    muted = true,
    disposed = false,
    phase = '',
    updates = 0,
    cues = 0;
  let rpm = 0,
    sliding = false,
    motor = false;
  function stats() {
    const ctx = original.ctx;
    const monitor = native ? globalThis.__tideHost?.soundStatus?.() : null;
    const running = native ? !!monitor?.running : ctx?.state === 'running';
    return {
      backend: native ? 'native-synth' : 'web-audio',
      running,
      ready: unlocked && running && !disposed && !muted,
      writtenFrames: monitor?.writtenFrames ?? null,
      nonSilentFrames: monitor?.nonSilentFrames ?? null,
      failures: monitor?.failures ?? null,
      contextTime: ctx?.currentTime ?? null,
      updates,
      cues,
      events: { ...events },
      rpm,
      sliding,
      muted,
    };
  }
  function unlock() {
    if (disposed || globalThis.__tideAgent) return;
    if (bank) bank.start();
    else {
      const opened = !!original.ctx;
      original.init();
      if (!opened) {
        original.reset();
        original.setMuted(muted);
      }
      original.resume();
    }
    unlocked = true;
  }
  function setMuted(value) {
    if (value === muted) return;
    muted = value;
    if (bank) bank.muted = value;
    else original.setMuted(value);
  }
  function play(name, method, ...args) {
    if (!unlocked || muted || disposed) return;
    if (bank ? !bank.play(name) : !original.ctx) return;
    if (!bank) original[method](...args);
    events[name] = (events[name] ?? 0) + 1;
    cues++;
  }
  function dispose() {
    if (disposed) return;
    setMuted(true);
    disposed = true;
    bank?.stop();
    original.destroy();
  }
  // The game owns the event timing, including wall penalties and splits.
  // Keep this per-session adapter outside the engine and the upstream files.
  engine.audio = {
    init() {
      if (unlocked && !bank && !disposed) original.init();
    },
    resume() {
      if (unlocked && !bank && !disposed) original.resume();
    },
    setCar(id) {
      original.setCar(id);
    },
    reset() {
      if (!bank) original.reset();
      else if (motor && !muted) bank.sustain([]);
      motor = false;
      rpm = 0;
      sliding = false;
    },
    setMuted,
    update(revs, load, slip, speed) {
      if (disposed || !unlocked || muted) return;
      rpm = revs;
      sliding = slip;
      if (bank) {
        if (!mixMotor(bank, revs, load, slip, speed)) return;
        motor = true;
      } else {
        if (!original.ctx) return;
        original.update(revs, load, slip, speed);
      }
      updates++;
    },
    playCountdownBeep(kind) {
      play(kind === 'go' ? 'go' : 'tick', 'playCountdownBeep', kind);
    },
    playGearShift(up) {
      play('shift', 'playGearShift', up);
    },
    playWallScrape() {
      play('scrape', 'playWallScrape');
    },
    playBackfirePop() {
      play('hit', 'playBackfirePop');
    },
    playCheckpointChime() {
      play(engine.timer.state === 'finished' ? 'win' : 'pickup', 'playCheckpointChime');
    },
    destroy: dispose,
  };
  return {
    unlock,
    update(model) {
      if (disposed) return false;
      const next = model.phase;
      setMuted(!unlocked || !!model.muted || !['countdown', 'racing', 'finished'].includes(next));
      // Timer.step emits the 2, 1 and GO events. Supply the initial 3.
      if (next === 'countdown' && phase !== next && phase !== 'paused' && model.countdown === 3)
        engine.audio.playCountdownBeep('tick');
      phase = next;
      return stats().ready;
    },
    get stats() {
      return stats();
    },
    dispose,
  };
}
