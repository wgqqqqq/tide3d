// Host adaptation for the pinned application. It still owns the game loop,
// simulation, journal, original Web HUD and the actions behind every control.
import { GameAudio } from '@tide3d/engine';
import { createCampusUI } from './city-live-ui.js';

let audio;
let observe;
export function onCityFrame(fn) {
  observe = fn;
}

// Only discrete sound effects and a synthesized vehicle/air bed. The web
// game's streaming audio and music paths are not included in this build.
export class AudioBus {
  constructor(game) {
    this.game = game;
    this.bank = new GameAudio();
    this.events = {};
    this.manualMute = false;
    this.quiet = false;
    this.unlocked = false;
    this.motor = false;
    this.updates = 0;
    this.bank.start();
    audio = this;
    addEventListener('pagehide', (e) => {
      if (!e.persisted) this.bank.stop();
    });
  }

  unlock() {
    this.unlocked = true;
  }

  silence(quiet) {
    this.quiet = quiet;
    this.sync();
  }

  sync() {
    const muted = this.quiet || this.manualMute || !this.game.options.volume;
    if (this.bank.muted !== muted) this.bank.muted = muted;
    if (muted) this.motor = false;
    return this.unlocked && !muted;
  }

  play(name, volume = 1) {
    if (!this.sync()) return;
    const [frequency, endFrequency, duration] = {
      start: [285, 610, 0.17],
      ring: [740, 900, 0.13],
      collect: [420, 1020, 0.12],
      boost: [180, 420, 0.18],
      success: [430, 1500, 0.35],
      fail: [300, 86, 0.32],
      crash: [152, 32, 0.18],
      step: [75, 36, 0.041],
      land: [135, 41, 0.09],
      kick: [122, 47, 0.083],
      shutter: [410, 120, 0.055],
      bell: [845, 824, 0.26],
      horn: [365, 345, 0.23],
      cat: [515, 326, 0.22],
    }[name] || [395, 290, 0.065];
    this.bank.define(name, {
      frequency,
      endFrequency,
      duration,
      volume: Math.min(1, this.game.options.volume * volume * 0.19),
    });
    if (this.bank.play(name)) this.events[name] = (this.events[name] || 0) + 1;
  }

  update(dt, paused) {
    const { p, currentSpeed, options } = this.game;
    if (!this.sync()) return;
    if (paused || !(p.ride || p.gliding) || currentSpeed < 0.3) {
      if (this.motor) this.bank.sustain([]);
      this.motor = false;
      return;
    }
    const speed = Math.min(1, currentSpeed / 20);
    const layers = [
      {
        wave: 'noise',
        frequency: 250 + speed * 750,
        volume: speed * options.volume * 0.29,
      },
    ];
    if (p.ride && !['board', 'bike'].includes(p.ride.kind))
      layers.push({
        wave: 'sawtooth',
        frequency: 45 + speed * 135,
        volume: 0.05 * options.volume,
        cutoff: 470,
      });
    if (this.bank.sustain(layers)) {
      this.motor = true;
      this.updates++;
    }
  }

  stats() {
    return {
      events: { ...this.events },
      updates: this.updates,
      muted: this.bank.muted,
      ...globalThis.__tideHost?.soundStatus?.(),
    };
  }
}

function command(c, action) {
  if (action === 'muteFx') {
    audio.manualMute = !audio.manualMute;
    audio.sync();
  } else c.act(action);
}

// The pinned app normally selects these lists with a pointer. Look up the
// currently rendered choices so keyboard navigation also tracks saved games.
function navigate(c, direction) {
  const tab = c.panel.current;
  if (tab !== 'missions' && tab !== 'garage') return;
  const nodes = [...document.querySelectorAll(tab === 'missions' ? '.list-job' : '.pick-ride')];
  if (!nodes.length) return;
  const index = nodes.findIndex((n) => n.classList.contains('selected'));
  command(c, nodes[(index + direction + nodes.length) % nodes.length].dataset.act);
}

export function installCity() {
  // This old interaction benchmark patches generated WebGL chunks at
  // startup, before the client is assigned. Explicitly label the approximation.
  globalThis.__tideHost.shaderPolicy = 'legacy';
  console.warn(
    'Campus compatibility profile: approximate scene shaders, onBeforeCompile edits omitted.',
  );
  const native = globalThis.__tideHost.native;
  const ui = native ? createCampusUI() : null;
  addEventListener('keydown', (e) => {
    const c = globalThis.client;
    if (!c || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
    if (['Backspace', 'KeyI'].includes(e.code)) {
      e.preventDefault();
      if (!e.repeat) command(c, e.code === 'Backspace' ? 'escape' : 'muteFx');
    } else if (e.code.startsWith('Arrow') && ['missions', 'garage'].includes(c.panel.current)) {
      e.preventDefault();
      navigate(c, ['ArrowUp', 'ArrowLeft'].includes(e.code) ? -1 : 1);
    }
  });
  addEventListener('blur', () => {
    const c = globalThis.client;
    if (!c) return;
    c.input.clear();
    if (c.mode() === 'game' && !c.g.swim && !c.g.hoops && !c.g.rc.open && !c.g.seminar.round)
      c.act('pause');
  });
  if (ui) {
    addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !globalThis.client) return;
      const action = ui.hit(e.clientX / innerWidth, e.clientY / innerHeight);
      if (action) {
        audio.unlock();
        command(globalThis.client, action);
      }
    });
    addEventListener('pagehide', () => ui.dispose());
  }
  function attach() {
    const c = globalThis.client;
    if (!c) return requestAnimationFrame(attach);
    const { city } = c;
    // Shader-driven spray, rain streaks and sparks require GPU primitive
    // support. Keep ordinary meshes and report omitted effects in diagnostics.
    city.renderer.unsupportedPrimitives = 'skip';
    const render = city.renderer.render.bind(city.renderer);
    city.renderer.render = (scene, camera) => {
      if (city.renderer.getRenderTarget()) return render(scene, camera);
      const dispose = ui?.show(c, audio.bank.muted, city.renderer.overlayRoot ?? scene, camera);
      try {
        return render(scene, camera);
      } finally {
        dispose?.();
        observe?.(c, audio.stats());
      }
    };
  }
  requestAnimationFrame(attach);
}
