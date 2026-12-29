// Opt-in document host for trusted packaged HTML. linkedom parses the original
// markup and maintains a real DOM tree, but does not paint CSS or execute tags.
import * as DOM from 'linkedom/worker';
import { bindCanvas } from './canvas.js';

// One checkpoint per document origin. Keys are arbitrary strings and never
// become filesystem paths. Commit before swapping the in-memory snapshot.
export class Storage {
  #entries = new Map();
  #backend;
  constructor(backend) {
    this.#backend = backend;
    const raw = backend?.getItem('document.v1');
    if (raw) this.#entries = new Map(JSON.parse(raw));
  }
  #commit(next) {
    this.#backend?.setItem('document.v1', JSON.stringify([...next]));
    this.#entries = next;
  }
  get length() {
    return this.#entries.size;
  }
  getItem(k) {
    return this.#entries.get(String(k)) ?? null;
  }
  setItem(k, v) {
    const value = String(v);
    if (this.getItem(k) !== value) this.#commit(new Map(this.#entries).set(String(k), value));
  }
  removeItem(k) {
    const next = new Map(this.#entries);
    if (next.delete(String(k))) this.#commit(next);
  }
  clear() {
    if (this.length) this.#commit(new Map());
  }
  key(i) {
    return [...this.#entries.keys()][i] ?? null;
  }
}

function timers(root, trackStartup) {
  let serial = 0;
  const tasks = new Map();
  const tick = root.__step;
  // HTML applications can throttle their very first render by comparing
  // performance.now() to navigation time. Count real initialization before
  // switching to the deterministic replay clock at the first animation tick.
  const navigation = Date.now();
  const clock = root.performance.now;
  let epoch = trackStartup ? undefined : 0;
  if (trackStartup)
    root.performance.now = () => (epoch === undefined ? Date.now() - navigation : clock());
  root.clearTimeout = root.clearInterval = (id) => tasks.delete(id);
  root.setTimeout = (fn, delay, ...args) => {
    const id = ++serial;
    const due = performance.now() + Math.max(0, Number(delay) || 0);
    const run = () => {
      if (tasks.delete(id)) fn(...args);
    };
    tasks.set(id, { run, due });
    // QuickJS drains jobs before the first scene submission.
    if (due <= performance.now()) Promise.resolve().then(run);
    return id;
  };
  root.setInterval = (fn, delay, ...args) => {
    const id = ++serial,
      period = Math.max(1, Number(delay) || 1);
    const task = {
      due: performance.now() + period,
      run() {
        task.due += period;
        fn(...args);
      },
    };
    tasks.set(id, task);
    return id;
  };
  root.__step = (ms) => {
    epoch ??= Math.max(0, Date.now() - navigation);
    ms += epoch;
    tick(ms);
    for (const [id, task] of [...tasks]) if (tasks.has(id) && task.due <= ms) task.run();
  };
}

export function installDocument(markup, fonts = [], search = '', trackStartup = false) {
  const root = globalThis;
  if (!root.__tideHost?.native) return;
  const report = root.console.error;
  root.console.error = (err, ...messages) => {
    if (err instanceof Error) throw err;
    report(err, ...messages);
  };
  for (const [name, value] of Object.entries(DOM)) {
    if (/^(HTML|SVG|Element|Node|Event|CustomEvent|Document|Text|DOMParser)/.test(name))
      root[name] = value;
  }
  const target = new DOM.EventTarget();
  for (const method of ['dispatchEvent', 'addEventListener', 'removeEventListener'])
    root[method] = target[method].bind(target);
  // CSSStyleDeclaration returns an empty string for absent style properties.
  // Three's SVGLoader checks this before parsing inline presentation attributes.
  const descriptor = Object.getOwnPropertyDescriptor(DOM.Element.prototype, 'style');
  const styles = new WeakMap();
  Object.defineProperty(DOM.Element.prototype, 'style', {
    configurable: true,
    get() {
      if (!styles.has(this))
        styles.set(
          this,
          new Proxy(descriptor.get.call(this), {
            get(style, key) {
              return style[key] ?? '';
            },
          }),
        );
      return styles.get(this);
    },
  });
  bindCanvas(DOM.HTMLCanvasElement);
  const ready = [];
  for (const [family, bytes] of fonts)
    if (__native.addFont(bytes)) ready.push({ family, status: 'loaded' });
  const document = (root.document = new DOM.DOMParser().parseFromString(markup, 'text/html'));
  document.fonts = {
    ready: Promise.resolve(ready),
    async load(spec) {
      return ready.filter((f) => spec.toLowerCase().includes(f.family.toLowerCase()));
    },
  };
  document.hidden = false;
  document.visibilityState = 'visible';
  root.location = { href: 'app://local/' + search, protocol: 'app:', search };
  root.screen = { width: innerWidth, height: innerHeight };
  root.localStorage = new Storage(root.__tideStorage);
  root.sessionStorage = new Storage();
  root.matchMedia = (query) =>
    Object.assign(new DOM.EventTarget(), {
      media: query,
      matches: query.includes('landscape') && innerWidth > innerHeight,
    });
  root.getComputedStyle = (element) => element.style;
  root.Audio = class extends DOM.EventTarget {
    constructor(src) {
      super();
      this.src = src;
      this.paused = true;
    }
    async play() {
      throw new Error('Audio unavailable on this host');
    }
    pause() {
      this.paused = true;
    }
  };
  root.Image = class extends DOM.HTMLImageElement {
    constructor() {
      super(document);
    }
  };
  const src = Object.getOwnPropertyDescriptor(DOM.HTMLImageElement.prototype, 'src');
  Object.defineProperty(DOM.HTMLImageElement.prototype, 'src', {
    get: src.get,
    configurable: true,
    set(url) {
      src.set.call(this, url);
      const bytes =
        root.__tideAssets?.[url] ?? root.__tideAssets?.[String(url).replace(/^\.\//, '')];
      if (!bytes) throw new Error('Missing bundled texture ' + url);
      root.__tideHost.loadImage(this, bytes);
      this.complete = true;
      Promise.resolve().then(() => this.dispatchEvent(new DOM.Event('load')));
    },
  });
  const proto = DOM.HTMLElement.prototype;
  // Support the timing and completion of simple DOM fades; layout and CSS
  // painting remain outside the native 3D render pass.
  proto.animate = function (frames, options) {
    const duration = typeof options === 'number' ? options : options?.duration || 0;
    const initial = frames[0] || {},
      final = frames.at(-1) || {};
    const keys = Object.keys(final).filter((k) => k !== 'offset' && k !== 'easing');
    const restore = Object.fromEntries(keys.map((k) => [k, this.style[k]]));
    const start = performance.now();
    let id, done;
    const animation = {
      playState: 'running',
      finished: new Promise((resolve) => (done = resolve)),
    };
    const stop = (finish) => {
      if (animation.playState !== 'running') return;
      cancelAnimationFrame(id);
      Object.assign(this.style, finish && options?.fill === 'forwards' ? final : restore);
      animation.playState = finish ? 'finished' : 'idle';
      done(animation);
      if (finish) animation.onfinish?.();
      else animation.oncancel?.();
    };
    animation.cancel = () => stop(false);
    animation.finish = () => stop(true);
    const tick = (ms) => {
      const ratio = duration ? Math.min(1, (ms - start) / duration) : 1;
      for (const k of keys) {
        const a = Number(initial[k]),
          b = Number(final[k]);
        if (Number.isFinite(a + b)) this.style[k] = String(a + (b - a) * ratio);
      }
      if (ratio >= 1) animation.finish();
      else id = requestAnimationFrame(tick);
    };
    tick(start);
    return animation;
  };
  const pointers = new Map();
  // A texture-backed document has no scrollable CSS viewport.
  proto.scrollIntoView ??= function () {};
  proto.setPointerCapture = function (id) {
    pointers.set(id, this);
  };
  proto.hasPointerCapture = function (id) {
    return pointers.get(id) === this;
  };
  proto.releasePointerCapture = function (id) {
    if (pointers.get(id) === this) pointers.delete(id);
  };
  Object.defineProperties(proto, {
    clientWidth: {
      get() {
        return Math.round(this.getBoundingClientRect().width);
      },
    },
    clientHeight: {
      get() {
        return Math.round(this.getBoundingClientRect().height);
      },
    },
  });
  proto.getBoundingClientRect = function () {
    const width = this.hidden ? 0 : parseFloat(this.style.width) || this.width || innerWidth;
    const height = this.hidden ? 0 : parseFloat(this.style.height) || this.height || innerHeight;
    return { left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height };
  };
  root.KeyboardEvent = class extends DOM.Event {
    constructor(type, init) {
      super(type, { bubbles: true, cancelable: true });
      Object.assign(this, init);
    }
  };
  root.__keyboard = (code, pressed, repeat = false) => {
    root.dispatchEvent(
      new root.KeyboardEvent(pressed ? 'keydown' : 'keyup', {
        code,
        key: code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
        repeat,
      }),
    );
  };
  // The document adapter replaces the host event target. Route desktop
  // focus and pointer edges to the same target as keyboard input.
  root.__blur = () => root.dispatchEvent(new DOM.Event('blur'));
  const pointer = (type, x, y) =>
    root.dispatchEvent(
      Object.assign(new DOM.Event(type, { cancelable: true }), {
        clientX: x,
        clientY: y,
        button: type === 'pointermove' ? -1 : 0,
        pointerId: 1,
        pointerType: 'mouse',
      }),
    );
  root.__pointerButton = (x, y, down) => pointer(down ? 'pointerdown' : 'pointerup', x, y);
  root.__pointerCancel = (x, y) => pointer('pointercancel', x, y);
  const size = root.__resize;
  root.__resize = (w, h) => {
    size(w, h);
    root.dispatchEvent(new DOM.Event('resize'));
  };
  root.__pointer = (x, y) => {
    document.dispatchEvent(Object.assign(new DOM.Event('mousemove'), { clientX: x, clientY: y }));
    pointer('pointermove', x, y);
  };
  timers(root, trackStartup);
}
