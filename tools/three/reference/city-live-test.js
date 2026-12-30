// Verification-only controls. Observe the game's own results and persisted
// journal. Only keyboard events and existing panel buttons drive gameplay.
import { onCityFrame } from './city-live.js';

export function installTest() {
  globalThis.__tideHost.measureTimings = true;
  const held = new Set();
  let edges = 0,
    clicks = 0;
  function key(code, pressed) {
    if (held.has(code) === pressed) return;
    if (pressed) held.add(code);
    else held.delete(code);
    edges++;
    if (globalThis.__tideHost.native) globalThis.__keyboard(code, pressed);
    else
      dispatchEvent(
        new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
          code,
          cancelable: true,
        }),
      );
  }
  function tap(code) {
    key(code, true);
    key(code, false);
  }
  function click(action, root = '#panel-root') {
    const b = document.querySelector(root + ' [data-act="' + action + '"]');
    if (!b) throw Error('No panel action ' + action);
    b.click();
    clicks++;
  }
  const assert = (v, msg) => {
    if (!v) throw Error('Campus check failed: ' + msg);
  };
  let frame = 0,
    frames = 0,
    previousFrames = 0,
    skipped = 0,
    interruptions = 0;
  let stage = 'title',
    queued,
    origin,
    before,
    lastJump = -1,
    paused,
    lastCapture;
  const go = (next, input) => {
    stage = next;
    queued = input;
  };
  onCityFrame((c, audio) => {
    const { g, panel } = c,
      { p, active: a, journal: j } = g;
    const b = a?.descent;
    const { info, domElement } = c.city.renderer;
    const tide = info.tide ?? {};
    frames++;
    skipped += tide.skippedShaderPrimitives ?? 0;
    if (queued) {
      const apply = queued;
      queued = null;
      apply();
      return;
    }
    frame++;
    // Test hosts may lose focus when another application takes the desktop.
    // Follow the normal resume path and reissue held controls only in QA.
    if (panel.current === 'pause' && !['pause', 'home'].includes(stage)) {
      assert(++interruptions < 5, 'unexpected repeated focus loss');
      for (const code of held) key(code, false);
      tap('Enter');
      if (stage === 'walk' || stage === 'ride') key('KeyW', true);
      return;
    }
    const now = performance.now();
    lastCapture ??= now;
    function progress() {
      const result = panel.current === 'result' ? panel.result : null;
      return {
        mode: c.mode(),
        panel: panel.current,
        quality: g.options.quality,
        elapsed: a?.elapsed ?? result?.time ?? 0,
        pages: b?.count ?? result?.hill?.pages ?? j.hillPages,
        distance: b?.d ?? null,
        jumps: j.jumps,
        rise: b?.rise ?? null,
        render: {
          frames,
          stageMs: now - lastCapture,
          stageFrames: frames - previousFrames,
          surface: [domElement.width, domElement.height],
          ...info.render,
          adapter: tide.adapter,
          path: tide.path,
          instances: tide.instances,
          nodesVisited: tide.nodesVisited,
          matrixMs: tide.matrixMs,
          batchMs: tide.batchMs,
          syncMs: tide.syncMs,
          submitMs: tide.submitMs,
          skippedShaderPrimitives: tide.skippedShaderPrimitives,
          skippedTotal: skipped,
        },
      };
    }
    if (now - lastCapture >= 300000)
      throw Error('Campus timeout waiting for ' + stage + ' ' + JSON.stringify(progress()));
    function save(done = false) {
      const result = panel.current === 'result' ? panel.result : null;
      globalThis.__capture(
        stage,
        {
          ...progress(),
          job: a?.job.id ?? result?.job.id ?? null,
          position: [p.x, p.z],
          ride: p.ride?.kind ?? null,
          interruptions,
          speed: g.currentSpeed,
          won: result?.win ?? null,
          medal: result?.medal ?? null,
          points: j.score,
          signs: g.progress,
          runs: j.jobs.downhill?.count ?? 0,
          saved: panel.storage,
          airborne: !p.grounded,
          edges,
          clicks,
          audio,
        },
        done,
      );
      frame = 0;
      previousFrames = frames;
      lastCapture = now;
    }

    if (b && a.countdown <= 0) {
      key('KeyA', b.next?.side === -1);
      key('KeyD', b.next?.side === 1);
      if (b.next?.jump && b.eta < 0.51 && b.cursor !== lastJump) {
        tap('Space');
        lastJump = b.cursor;
      }
    }
    if (panel.current === 'result' && stage !== 'result')
      throw Error('Reached results before ' + stage + ' ' + JSON.stringify(progress()));
    function enter() {
      tap('Enter');
      origin = [p.x, p.z];
      key('KeyW', true);
    }
    switch (stage) {
      case 'title':
        if (c.mode() !== 'title' || !document.getElementById('load').hidden) break;
        before = j.jobs.downhill?.count ?? 0;
        save();
        if (globalThis.__tideHost.native)
          go('settings', () => click('settings', '#title'));
        else go('walk', enter);
        break;
      case 'settings':
        if (panel.current !== 'settings') break;
        go('quality', () => click('quality.light'));
        break;
      case 'quality': {
        const stored = JSON.parse(localStorage.getItem('yuquan.v1.options'));
        assert(g.options.quality === 'light' && stored?.quality === 'light', 'quality selection');
        save();
        go('walk', () => {
          tap('Backspace');
          enter();
        });
        break;
      }
      case 'walk':
        if (Math.hypot(p.x - origin[0], p.z - origin[1]) < 3) break;
        key('KeyW', false);
        save();
        go('pause', () => tap('Backspace'));
        break;
      case 'pause':
        if (panel.current !== 'pause') break;
        paused ??= [now, p.x, p.z];
        if (now - paused[0] < 300) break;
        assert(paused[1] === p.x && paused[2] === p.z, 'player moved during pause');
        save();
        go('map', () => {
          tap('Enter');
          tap('KeyM');
        });
        break;
      case 'map':
        if (panel.current !== 'map' || frame < 2) break;
        save();
        go('garage', () => {
          tap('Backspace');
          tap('KeyB');
        });
        break;
      case 'garage':
        if (panel.current !== 'garage' || frame < 2) break;
        save();
        go('ride', () => {
          tap('Enter');
          key('KeyW', true);
        });
        break;
      case 'ride':
        if (!p.ride || g.currentSpeed < 2.5) break;
        key('KeyW', false);
        save();
        go('missions', () => tap('KeyJ'));
        break;
      case 'missions':
        if (panel.current !== 'missions') break;
        if (panel.job.id !== 'downhill') {
          tap('ArrowDown');
          break;
        }
        save();
        go('countdown', () => tap('Enter'));
        break;
      case 'countdown':
        if (b && a.countdown > 0 && a.countdown < 1.7) {
          save();
          go('course');
        }
        break;
      case 'course':
        if (b?.count >= 2 && b.gap > 3 && b.flash < 0.42) {
          save();
          go('jump');
        }
        break;
      case 'jump':
        if (b?.rise > 0.95) {
          save();
          go('target');
        }
        break;
      case 'target':
        if (b?.count >= 8 && b.gap > 3 && b.flash < 0.42) {
          save();
          go('result');
        }
        break;
      case 'result': {
        if (panel.current !== 'result') break;
        const r = panel.result,
          stored = JSON.parse(localStorage.getItem('yuquan.v1.journal'));
        assert(r.win && r.hill.pages >= 8 && r.medal > 0 && r.time > 0, 'downhill task');
        assert(
          stored?.jobs?.downhill?.count === before + 1 && stored.score === j.score,
          'journal not saved',
        );
        for (const code of held) key(code, false);
        save();
        go('retry', () => click('startJob.downhill'));
        break;
      }
      case 'retry':
        if (!b || a.countdown <= 0) break;
        assert(b.count === 0 && a.elapsed === 0, 'restart state');
        save();
        go('home', () => tap('Backspace'));
        break;
      case 'home':
        if (panel.current === 'pause') {
          click('leave');
          break;
        }
        if (panel.current === 'leave') {
          click('exit');
          break;
        }
        if (c.mode() !== 'title' || a) break;
        save();
        go('returned', () => tap('Enter'));
        break;
      case 'returned':
        if (c.mode() !== 'game') break;
        assert(!a && j.jobs.downhill?.count === before + 1, 're-enter campus');
        save(true);
        go('done');
        break;
    }
  });
}
