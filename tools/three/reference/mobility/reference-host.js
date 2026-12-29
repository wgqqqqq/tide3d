// Small three.js control with Canvas2D overlays and Web Audio cues.
import * as T from 'three';
const rgb = (c) => '#' + c.toString(16).padStart(6, '0');
export class GamePanel {
  constructor(w, h) {
    const c = (this.canvas = document.createElement('canvas'));
    c.width = this.width = w;
    c.height = this.height = h;
    this.ctx = c.getContext('2d');
    this.buttons = [];
  }
  clear() {
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.buttons.length = 0;
    return this;
  }
  rect(x, y, w, h, col) {
    this.ctx.fillStyle = rgb(col);
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    return this;
  }
  button(action, x, y, w, h) {
    this.buttons.push({ action, x, y, w, h });
    return this;
  }
  image({ data, width, height }, x, y) {
    const temp = document.createElement('canvas');
    temp.width = width;
    temp.height = height;
    temp
      .getContext('2d')
      .putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
    this.ctx.drawImage(temp, x, y);
    return this;
  }
  text(
    value,
    x,
    y,
    {
      color = 0xffffff,
      align = 'left',
      size,
      scale = 2,
      gap = scale,
      italic = false,
      maxWidth = this.width,
    } = {},
  ) {
    const c = this.ctx;
    c.fillStyle = rgb(color);
    c.textBaseline = 'middle';
    c.textAlign = align;
    if (size) {
      c.font = size + 'px system-ui,sans-serif';
      c.fillText(value, x, y + size / 2, maxWidth);
    } else {
      c.font = (italic ? 'italic ' : '') + 'bold ' + scale * 9.5 + 'px Menlo,monospace';
      const width = value.length * (5 * scale + gap) - gap;
      c.fillText(value, x, y + 3.5 * scale, Math.min(width, maxWidth));
    }
    return this;
  }
}

class Audio {
  definitions = new Map();
  muted = false;
  tones = [];
  define(k, v) {
    this.definitions.set(k, v);
  }
  enable() {
    if (!window.AudioContext) return;
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }
  play(k) {
    const c = this.ctx,
      v = this.definitions.get(k);
    if (!c || !v || this.muted) return;
    const tone = c.createOscillator(),
      g = c.createGain(),
      end = c.currentTime + v.duration;
    tone.frequency.setValueAtTime(v.frequency, c.currentTime);
    tone.frequency.exponentialRampToValueAtTime(v.endFrequency, end);
    g.gain.setValueAtTime(v.volume, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    tone.connect(g).connect(c.destination);
    tone.start();
    tone.stop(end);
  }
  sustain(layers) {
    const c = this.ctx;
    if (!c) return;
    while (this.tones.length > layers.length) this.tones.pop().source.stop();
    layers.forEach((layer, i) => {
      if (!this.tones[i]) {
        let source;
        if (layer.wave === 'noise') {
          source = c.createBufferSource();
          source.loop = true;
          source.buffer = c.createBuffer(1, c.sampleRate, c.sampleRate);
          const samples = source.buffer.getChannelData(0);
          for (let k = 0; k < samples.length; k++) samples[k] = 2 * Math.random() - 1;
        } else {
          source = c.createOscillator();
          source.type = layer.wave;
        }
        const gain = c.createGain(),
          filter = c.createBiquadFilter();
        gain.gain.value = 0;
        source.connect(filter).connect(gain).connect(c.destination);
        source.start();
        this.tones.push({ source, gain, filter });
      }
      const { source, gain, filter } = this.tones[i];
      if (source.frequency) source.frequency.setTargetAtTime(layer.frequency, c.currentTime, 0.02);
      filter.frequency.value = layer.cutoff ?? 16000;
      gain.gain.setTargetAtTime(this.muted ? 0 : layer.volume, c.currentTime, 0.02);
    });
  }
}
export class Game {
  tick = 0;
  audio = new Audio();
  updates = [];
  panels = [];
  held = new Set();
  edges = new Set();
  queue = [];
  actions = new Map();
  input = {
    on: (key, fn) => {
      if (!this.actions.has(key)) this.actions.set(key, []);
      this.actions.get(key).push(fn);
    },
    held: (key) => this.held.has(key),
    pressed: (key) => this.edges.has(key),
  };
  ui = {
    mount: (p, { x, y, width, height }) => {
      this.panels.push(p);
      Object.assign(p.canvas.style, {
        position: 'absolute',
        pointerEvents: 'none',
        left: x * 100 + '%',
        top: y * 100 + '%',
        width: width * 100 + '%',
        height: height * 100 + '%',
      });
      this.stage.append(p.canvas);
    },
  };
  constructor({ renderer, scene, camera, saveKey, keys }) {
    this.renderer = renderer ?? new T.WebGLRenderer({ antialias: true });
    this.scene = scene;
    this.camera = camera;
    this.saveKey = saveKey;
    const stage = (this.stage = document.createElement('div'));
    Object.assign(stage.style, {
      position: 'fixed',
      top: '50%',
      left: '50%',
      transform: 'translate(-50%,-50%)',
      width: 'min(100vw,160vh)',
      height: 'min(100vh,62.5vw)',
      touchAction: 'none',
    });
    document.body.append(stage);
    this.renderer.setSize(1280, 800, false);
    const canvas = this.renderer.domElement;
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' });
    stage.append(canvas);
    const map = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      Space: 'jump',
      KeyR: 'restart',
      KeyE: 'interact',
      ...keys,
    };
    for (const type of ['keydown', 'keyup'])
      window.addEventListener(type, (e) => {
        const action = map[e.code];
        if (!action || e.repeat || e.metaKey || e.altKey || e.ctrlKey) return;
        e.preventDefault();
        if (e.isTrusted && type === 'keydown') this.audio.enable();
        this.queue.push({ action, pressed: type === 'keydown' });
      });
    const touches = new Map();
    stage.onpointerdown = (e) => {
      this.audio.enable();
      for (const p of [...this.panels].reverse()) {
        const box = p.canvas.getBoundingClientRect();
        const u = ((e.clientX - box.left) / box.width) * p.width,
          v = ((e.clientY - box.top) / box.height) * p.height;
        const hit = p.buttons.find((b) => u >= b.x && v >= b.y && u < b.x + b.w && v < b.y + b.h);
        if (!hit) continue;
        stage.setPointerCapture(e.pointerId);
        touches.set(e.pointerId, hit.action);
        this.queue.push({ action: hit.action, pressed: true });
        return;
      }
    };
    stage.onpointercancel = stage.onpointerup = (e) => {
      if (touches.has(e.pointerId))
        this.queue.push({ action: touches.get(e.pointerId), pressed: false });
      touches.delete(e.pointerId);
    };
    addEventListener('blur', () => {
      this.held.clear();
      this.queue.length = 0;
      this.audio.sustain([]);
    });
  }
  save(data) {
    localStorage.setItem(this.saveKey, JSON.stringify(data));
  }
  load() {
    return JSON.parse(localStorage.getItem(this.saveKey) ?? 'null');
  }
  onTick(cb) {
    this.updates.push(cb);
  }
  step(events = []) {
    this.tick++;
    this.edges.clear();
    for (const { action, pressed } of [...this.queue, ...events]) {
      if (pressed && !this.held.has(action)) {
        this.held.add(action);
        this.edges.add(action);
        for (const fn of this.actions.get(action) ?? []) fn();
      } else if (!pressed) this.held.delete(action);
    }
    this.queue.length = 0;
    for (const f of this.updates) f({ tick: this.tick, delta: 1 / 60 });
  }
  render() {
    this.renderer.render(this.scene, this.camera);
  }
  start() {
    let previous,
      acc = 0;
    this.renderer.setAnimationLoop((now) => {
      acc += Math.min(0.1, (now - (previous ?? now)) / 1000);
      previous = now;
      while (acc >= 1 / 60) {
        this.step();
        acc -= 1 / 60;
      }
      this.render();
    });
  }
}
