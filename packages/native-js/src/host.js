// The native host supplies a canvas handle, frame clock, and event targets.
// DOM panels, networking and browser layout do not run on the render thread.
(() => {
  const root = globalThis;
  const listeners = new WeakMap();
  class Target {
    constructor() {
      listeners.set(this, new Map());
    }
    addEventListener(name, fn) {
      const map = listeners.get(this);
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
    }
    removeEventListener(name, fn) {
      listeners.get(this).get(name)?.delete(fn);
    }
    dispatchEvent(event) {
      for (const fn of listeners.get(this).get(event.type) ?? []) fn.call(this, event);
    }
  }
  class Element extends Target {
    style = {};
    children = [];
    width = 300;
    height = 150;
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    getRootNode() {
      return document;
    }
    get ownerDocument() {
      return document;
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    get clientWidth() {
      return this.width;
    }
    get clientHeight() {
      return this.height;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.width, height: this.height };
    }
    set src(url) {
      const data = root.__tideAssets?.[url];
      if (!data) throw Error('Missing bundled texture ' + url);
      Object.assign(this, __native.decode(data));
      this.complete = true;
      Promise.resolve().then(() => this.dispatchEvent({ type: 'load' }));
    }
  }
  const windowEvents = new Target();
  root.window = root.self = root;
  root.devicePixelRatio = 1;
  root.addEventListener = windowEvents.addEventListener.bind(windowEvents);
  root.removeEventListener = windowEvents.removeEventListener.bind(windowEvents);
  root.location = { search: '', href: 'app://local/' };
  root.document = Object.assign(new Target(), {
    body: new Element(),
    createElement: () => new Element(),
    createElementNS: () => new Element(),
  });
  root.navigator = { userAgent: 'Tide3D' };
  let time = 0,
    id = 0;
  root.performance = { now: () => time };
  root.console = {
    log() {},
    warn() {},
    error(...args) {
      throw Error(args.join(' '));
    },
  };
  const callbacks = new Map();
  root.requestAnimationFrame = (fn) => {
    callbacks.set(++id, fn);
    return id;
  };
  root.cancelAnimationFrame = (key) => callbacks.delete(key);
  root.__step = (ms) => {
    time = ms;
    for (const key of [...callbacks.keys()]) {
      const fn = callbacks.get(key);
      callbacks.delete(key);
      fn?.(ms);
    }
  };
  root.__resize = (w, h) => {
    root.innerWidth = w;
    root.innerHeight = h;
    windowEvents.dispatchEvent({ type: 'resize' });
  };
  root.__pointer = (x, y) =>
    document.dispatchEvent({ type: 'mousemove', clientX: x, clientY: y, preventDefault() {} });
  root.__keyboard = (code, pressed) =>
    windowEvents.dispatchEvent({
      type: pressed ? 'keydown' : 'keyup',
      code,
      repeat: false,
      preventDefault() {},
    });
  root.__blur = () => windowEvents.dispatchEvent({ type: 'blur' });
  root.__touch = (id, phase, x, y) => root.__tideHost.touch?.(id, phase, x, y);
  let connected = false;
  root.__tideHost = {
    native: true,
    playSound: (from, to, seconds, volume) => __native.playSound(from, to, seconds, volume),
    stopSounds: () => __native.stopSounds(),
    createSimulation: () => __native.createSimulation(),
    init() {},
    connect() {
      if (connected) throw Error('Only one renderer per native scene is supported');
      connected = true;
      return {
        ...__native,
        adapter: () => __native.adapterName,
        free() {},
        sync: (id, slot, world, matrices, colors) =>
          __native.sync(id, slot, Float32Array.from(world), matrices, colors),
        render: (width, height, view, palette) =>
          __native.render(Float32Array.from(view), Float32Array.from(palette)),
      };
    },
  };
})();
