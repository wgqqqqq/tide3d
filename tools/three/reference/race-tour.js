// Only included in the verification bundle. Follow the frame clock unless
// the caller explicitly requests grouped fixed steps for a quick check.
import { createDriver } from './race-drive.js';

globalThis.__raceTest = (engine, spline, send) => {
  const native = globalThis.__tideHost.native;
  const start = performance.now();
  const realtime = !globalThis.__fastTour;
  let credit = 0,
    extraPauses = 0;
  let driver,
    edges = 0,
    next = 0,
    wait = false,
    frames = 0,
    freeze;
  let timerAtPause,
    maxSpeed = 0;
  const tap = (code) => {
    send(code, true);
    send(code, false);
  };
  const click = (x, y) => {
    for (const down of [true, false])
      globalThis.__pointerButton(innerWidth * x, innerHeight * y, down);
  };
  const steps = [
    ['loading', (m) => m.phase === 'loading'],
    ['menu', (m) => m.phase === 'menu', () => click(0.2, 0.64)],
    ['countdown', (m) => m.phase === 'countdown'],
    ['driving', (m) => m.speed > 22, () => globalThis.__blur()],
    ['paused', (m) => m.phase === 'paused', () => tap('KeyP')],
    ['resume', (m) => m.phase === 'racing', () => tap('KeyM')],
    ['muted', (m) => m.phase === 'racing' && m.muted, () => tap('KeyM')],
    ['split1', (m) => m.splits === 1 && !m.muted],
    ['split2', (m) => m.splits === 2],
    ['split3', (m) => m.splits === 3],
    ['finish', (m) => m.phase === 'finished', () => click(0.2, 0.64)],
    ['restart', (m) => m.phase === 'countdown', () => tap('KeyP')],
    ['back', (m) => m.phase === 'paused', () => click(0.28, 0.74)],
    ['returned', (m) => m.phase === 'menu'],
  ];
  globalThis.__raceAck = () => {
    wait = false;
  };
  return {
    start() {
      credit = 0;
      freeze = null;
      driver = createDriver(engine, spline, (key, pressed) => {
        edges++;
        send(key, pressed);
      });
    },
    release() {
      driver?.release();
    },
    beforeFrame() {
      if (!wait || !native) return;
      if (++frames < 3) return;
      wait = false;
      steps[next - 1][2]?.();
    },
    advance(delta) {
      if ((wait || steps[next]?.[0] === 'resume') && freeze) return freeze;
      let s;
      credit += delta * 60;
      const count = realtime ? Math.floor(credit) : engine.timer.state === 'running' ? 30 : 6;
      if (realtime) credit -= count;
      if (!count) return freeze ?? engine.update(0);
      for (let i = 0; i < count; i++) {
        driver();
        s = engine.update(1 / 60);
        if (engine.timer.state === 'finished') break;
      }
      freeze = s;
      return s;
    },
    present(m, extra) {
      if (m.phase === 'error') throw Error(extra.failure);
      if (next >= steps.length) return;
      if (native) globalThis.__tideReplayProbe = null;
      if (wait) return;
      const [capture, matches] = steps[next];
      maxSpeed = Math.max(maxSpeed, m.speed);
      // The system can deliver a second focus loss while validating a
      // long stage. Record the interruption and use the normal resume key.
      // A real player always decides when to resume in the interactive build.
      if (m.phase === 'paused' && ['split1', 'split2', 'split3', 'finish'].includes(capture)) {
        if (++extraPauses > 4) throw Error('Unexpected repeated focus loss');
        if (native)
          globalThis.__tideReplayProbe = {
            capture: 'pause-' + extraPauses,
            time: m.time,
            phase: m.phase,
          };
        tap('KeyP');
        return;
      }
      if (!matches(m)) {
        if (
          performance.now() - start > (realtime ? 420000 : 125000) ||
          engine.timer.stepCount > 24000
        )
          throw Error(
            'Race timed out at ' +
              capture +
              ' (' +
              m.phase +
              ', step ' +
              engine.timer.stepCount +
              ')',
          );
        return;
      }
      if (capture === 'paused') timerAtPause = engine.timer.stepCount;
      const {
        phase,
        time,
        progress,
        speed,
        rpm,
        gear,
        muted,
        penalty,
        best,
        splits,
        totalSplits,
        countdown,
      } = m;
      const { stepCount, state } = engine.timer;
      globalThis.__tideReplayProbe = {
        capture,
        realtime,
        phase,
        time,
        progress,
        speed,
        rpm,
        gear,
        muted,
        penalty,
        best,
        splits,
        totalSplits,
        countdown,
        stepCount,
        timer: state,
        timerAtPause,
        edges,
        extraPauses,
        maxSpeed,
        distance: m.state.currentS,
        respawns: m.state.respawnCount,
        hash: capture === 'finish' ? engine.recorder.computeHash() : null,
        elapsedMs: performance.now() - start,
        ...extra,
        done: next + 1 === steps.length,
      };
      frames = 0;
      next++;
      // Loading is also advanced by asynchronous build jobs.
      wait = capture !== 'loading';
    },
  };
};
