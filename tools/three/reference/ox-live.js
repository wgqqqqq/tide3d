// Local compatibility adapter for the pinned game entry. The original
// keeps ownership of its world, bike, rider, race, recorder and PostFX.
import { GameSession, GameAudio } from '@tide3d/engine';
import { createPanels } from './ox-live-ui.js';

// Effects only. This host never loads the original audio module or a song.
export class AudioEngine {
  bank = new GameAudio();
  events = {};
  updates = 0;
  muted = false;
  suspended = false;
  constructor() {
    this.bank
      .define('thump', { frequency: 130, endFrequency: 48, duration: 0.09 })
      .define('beep', { frequency: 640, duration: 0.09 })
      .define('go', { frequency: 980, duration: 0.19 })
      .define('horn', { frequency: 280, endFrequency: 210, duration: 0.34 })
      .define('crash', {
        frequency: 110,
        endFrequency: 26,
        duration: 0.41,
        volume: 0.19,
      });
    this.bank.start();
  }
  init() {
    this.suspend(false);
  }
  suspend(next) {
    this.suspended = next;
    this.bank.muted = this.muted || next;
  }
  toggle() {
    this.muted = !this.muted;
    this.suspend(this.suspended);
  }
  cue(name) {
    if (this.bank.play(name)) this.events[name] = (this.events[name] ?? 0) + 1;
  }
  beep(go) {
    this.cue(go ? 'go' : 'beep');
  }
  horn() {
    this.cue('horn');
  }
  thump() {
    this.cue('thump');
  }
  crash() {
    this.cue('crash');
  }
  trickArp() {
    this.cue('switch');
  }
  ding() {
    this.cue('pickup');
  }
  update(speed, zone, pedal, coast, boost) {
    const wind = Math.min(1, speed / 32);
    if (
      this.bank.sustain([
        { wave: 'noise', frequency: 640 + 1250 * wind, volume: wind * 0.34 },
        {
          wave: 'noise',
          frequency: 120 + zone * 78,
          volume: wind * (coast ? 0.3 : 0.18),
        },
        {
          wave: 'sawtooth',
          frequency: 36 + wind * 44,
          cutoff: 240,
          volume: pedal ? 0.018 : 0,
        },
        { wave: 'noise', frequency: 3100, volume: boost ? 0.32 : 0 },
      ])
    )
      this.updates++;
  }
  stats() {
    return {
      muted: this.muted,
      suspended: this.suspended,
      updates: this.updates,
      events: { ...this.events },
      ...globalThis.__tideHost?.soundStatus?.(),
    };
  }
}

let verifier;
export function verifyRun(factory) {
  verifier = factory;
}
export function installOx() {
  // Wait for the upstream asynchronous build and the renderer. Attach to
  // the final screen pass only, keeping its offscreen chain untouched.
  function connect() {
    const game = window.__game;
    if (!game?.post) {
      requestAnimationFrame(connect);
      return;
    }
    const { renderer, audio } = game;
    const ui = createPanels(game);
    const session = new GameSession({
      onChange(phase) {
        if (phase === 'paused' || phase === 'menu') {
          game.input.endFrame();
          if (phase === 'paused') audio.suspend(true);
          else audio.bank.sustain([]);
        } else if (phase === 'playing') audio.suspend(false);
      },
    });
    session.ready();
    const draw = renderer.render.bind(renderer);
    renderer.render = (scene, camera) => {
      if (renderer.getRenderTarget()) return draw(scene, camera);
      const detach = ui.overlay(renderer.overlayRoot ?? scene, camera, session);
      try {
        return draw(scene, camera);
      } finally {
        detach();
      }
    };
    const tick = game.tick.bind(game);
    game.tick = (dt) => {
      if (session.phase === 'paused' || (session.phase === 'menu' && game.state !== 'menu')) {
        game.input.endFrame();
        game.post.render();
        return;
      }
      if (game.state === 'countdown' && !session.playing) session.start();
      tick(dt);
      if (game.state !== 'racing') audio.bank.sustain([]);
      if (game.state === 'results' && session.finish()) audio.cue('win');
    };
    function act(action) {
      switch (action) {
        case 'primary':
          if (session.phase === 'paused') {
            session.resume();
            break;
          }
          if (!['menu', 'finished'].includes(session.phase)) break;
          document.getElementById(game.state === 'menu' ? 'btn-start' : 'btn-restart').click();
          session.start();
          break;
        case 'restart':
          if (session.restart()) document.getElementById('btn-restart').click();
          break;
        case 'pause':
          if (!session.resume()) session.pause();
          break;
        case 'sound':
          audio.toggle();
          break;
        case 'replay':
          if (session.phase === 'finished') document.getElementById('btn-replay').click();
          break;
        case 'menu':
          session.menu();
          break;
      }
    }
    const shortcuts = {
      Enter: 'primary',
      NumpadEnter: 'primary',
      KeyM: 'sound',
      KeyP: 'pause',
      KeyV: 'replay',
      Backspace: 'menu',
    };
    addEventListener('keydown', (event) => {
      if (event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      // The upstream already handles R; keep the session in sync.
      if (event.code === 'KeyR' && game.state === 'countdown') {
        if (!session.restart()) session.start();
      }
      const action = shortcuts[event.code];
      if (action) {
        event.preventDefault();
        act(action);
      }
    });
    addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const hit = ui.hit(event.clientX / innerWidth, event.clientY / innerHeight);
      if (hit) {
        event.preventDefault();
        act(hit);
      }
    });
    addEventListener('pagehide', (e) => {
      if (e.persisted) {
        session.pause();
        return;
      }
      session.dispose();
      audio.bank.stop();
      ui.dispose();
    });
    if (verifier) {
      const frame = verifier(game, session);
      let ready = false;
      renderer.ready.then(() => {
        ready = true;
      });
      function run() {
        if ((ready || globalThis.__tideHost?.native) && frame()) return;
        requestAnimationFrame(run);
      }
      run();
    }
  }
  requestAnimationFrame(connect);
}
