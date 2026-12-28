// QA only. The upstream demo clock runs every physics and gameplay step.
// Between displayed frames defer expensive drawing and visual tile uploads.
// The original T key is the sole means of requesting a player rescue.
import { verifyRun } from './ox-live.js';
import { makePilot } from './ox-live-pilot.js';

function check(ok, msg) {
  if (!ok) throw Error('OX verification: ' + msg);
}

export function installTest() {
  globalThis.__DEMO_FIXED_STEP = true;
  let seed = 41076;
  Math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  verifyRun((game, session) => {
    let edges = 0,
      rescues = 0,
      tricks = 0,
      steps = 0,
      frames = 0,
      passes = 0,
      queued,
      time = 0,
      start = 0,
      index = 0;
    const { race, renderer, track, audio, playerBike: bike } = game;
    const r = race.player;
    const send = (code, down) => {
      edges++;
      if (code === 'KeyT' && down) rescues++;
      if (globalThis.__tideHost.native) globalThis.__keyboard(code, down);
      else
        dispatchEvent(
          new KeyboardEvent(down ? 'keydown' : 'keyup', {
            code,
            cancelable: true,
          }),
        );
    };
    const tap = (code) => {
      send(code, true);
      send(code, false);
    };
    const pilot = makePilot(game, send);
    let display = true;
    for (const [target, method] of [
      [game.post, 'render'],
      [game.clipmapRef, 'update'],
      [game.foliageRef, 'update'],
      [game.hud, 'drawProfile'],
    ]) {
      const draw = target[method].bind(target);
      target[method] = (...args) => {
        if (display) draw(...args);
      };
    }
    const checks = [
      ['menu', () => game.state === 'menu', () => tap('Enter')],
      ['countdown', () => game.state === 'countdown'],
      [
        'racing',
        () => game.state === 'racing' && r.progressS > 35,
        () => {
          pilot.release();
          time = race.time;
          tap('KeyP');
        },
      ],
      [
        'paused',
        () => session.phase === 'paused' && race.time === time && audio.suspended,
        () => tap('KeyP'),
      ],
      [
        'resume',
        () => game.state === 'racing' && race.time > time && !audio.suspended,
        () => tap('KeyM'),
      ],
      ['muted', () => audio.muted, () => tap('KeyM')],
      ['air', () => bike.activeTrickName && bike.airTime > 0.13],
      ['ridge', () => r.progressS > 740 && !bike.crashed && bike.onGround],
      ['gate-1', () => r.nextCp === 1 && !audio.muted],
      ['descent', () => r.progressS > 1530 && !bike.crashed && bike.onGround],
      ['gate-2', () => r.nextCp === 2],
      ['valley', () => r.progressS > 3240 && !bike.crashed && bike.onGround],
      ['gate-3', () => r.nextCp === 3],
      ['sprint', () => r.progressS > 4360 && !bike.crashed && bike.onGround],
      ['finish', () => r.finishTime !== null],
      [
        'results',
        () => game.state === 'results',
        () => {
          check(
            r.nextCp === track.wd.checkpoints.length &&
              r.splitTimes.every((t, i, a) => t > (a[i - 1] || 0) && t < r.finishTime),
            'checkpoint sequence',
          );
          check(r.finishTime > 0 && race.bestTime <= r.finishTime, 'result / ghost time');
          check(audio.updates > 0 && audio.events.pickup === r.nextCp, 'missing event audio');
          start = r.finishTime;
          if (bike.biggestAirRecord?.length >= 4) {
            // Results are the only path to replay. Skip with the normal key.
            checks.splice(
              index,
              0,
              ['replay', () => game.state === 'replay', () => tap('Space')],
              ['standings', () => game.state === 'results', () => tap('Enter')],
            );
            tap('KeyV');
          } else tap('Enter');
        },
      ],
      [
        'restart',
        () =>
          game.state === 'countdown' &&
          race.time === 0 &&
          r.nextCp === 0 &&
          r.finishTime === null &&
          race.bestTime <= start,
        () => tap('Backspace'),
      ],
      ['returned', () => session.phase === 'menu'],
    ];
    return () => {
      if (queued) {
        const input = queued;
        queued = null;
        input();
      }
      if (session.phase === 'paused' && checks[index][0] !== 'paused') tap('KeyP');
      const grouped = /^(gate-|ridge|descent|valley|sprint|finish)/.test(checks[index][0]);
      const group = grouped ? 36 : 1;
      const before = renderer.info.render.frame;
      for (let i = 0; i < group; i++) {
        display = i === group - 1;
        if (game.state === 'racing' && session.playing && r.finishTime === null) {
          pilot();
          if (!bike.crashed && !bike.onGround && !bike.activeTrickName && bike.airTime > 0.04) {
            tap('Digit2');
            tricks++;
          }
        } else pilot.release();
        game.stepDemoFrame();
        steps++;
      }
      frames++;
      passes = renderer.info.render.frame - before;
      check(passes === 8, 'expected 8 passes, got ' + passes);
      const [label, match, action] = checks[index];
      check(
        steps < 25000,
        'timeout at ' +
          label +
          ' / ' +
          game.state +
          ' / ' +
          r.progressS +
          ' / ' +
          rescues +
          ' rescues',
      );
      if (!match()) return false;
      queued = action;
      index++;
      const done = index === checks.length;
      globalThis.__capture(
        label,
        {
          state: game.state,
          phase: session.phase,
          elapsed: race.time,
          finish: r.finishTime,
          best: race.bestTime,
          score: bike.runTrickTotal,
          tricks,
          activeTrick: bike.activeTrickName,
          air: bike.biggestAirHeight,
          rank: race.playerOrdinal(),
          racers: race.racers.length,
          speed: bike.speedKmh,
          distance: r.progressS,
          length: track.length,
          checkpoints: r.nextCp,
          splits: r.splitTimes,
          edges,
          rescues,
          steps,
          frames,
          passes,
          mode: 'grouped-30Hz',
          audio: audio.stats(),
        },
        done,
      );
      return done;
    };
  });
}
