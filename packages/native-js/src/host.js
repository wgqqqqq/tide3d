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
      const data =
        root.__tideAssets?.[url] ?? root.__tideAssets?.[String(url).replace(/^\.\//, '')];
      if (!data) throw Error('Missing bundled texture ' + url);
      loadImage(this, data);
      this.complete = true;
      Promise.resolve().then(() => this.dispatchEvent({ type: 'load' }));
    }
  }
  // A prepared source belongs to its image, not a renderer or URL. The
  // first upload transfers the native pixels. Asking for .data instead
  // materializes a stable mutable array and disables the native shortcut.
  const images = new WeakMap();
  function replacePixels(image, data) {
    Object.defineProperty(image, 'data', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: data,
    });
    images.delete(image);
    return data;
  }
  function pixels() {
    return replacePixels(this, images.get(this).pixels());
  }
  function loadImage(image, bytes) {
    const source = __native.prepareWebP?.(bytes);
    if (!source) {
      Object.assign(image, __native.decode(bytes));
      return;
    }
    image.width = source.width;
    image.height = source.height;
    images.set(image, source);
    Object.defineProperty(image, 'data', {
      configurable: true,
      enumerable: true,
      get: pixels,
      set(data) {
        replacePixels(this, data);
      },
    });
  }
  function imageSource(image) {
    const source = images.get(image);
    if (
      source &&
      source.width === image.width &&
      source.height === image.height &&
      Object.getOwnPropertyDescriptor(image, 'data')?.get === pixels
    )
      return source;
    return null;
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
  const step = (ms) => {
    time = ms;
    for (const key of [...callbacks.keys()]) {
      const fn = callbacks.get(key);
      callbacks.delete(key);
      fn?.(ms);
    }
  };
  root.__step = step;
  // Read after draining microtasks. A custom step (e.g. the document host
  // running timers) may have work outside our RAF queue. Keep it running.
  Object.defineProperty(root, '__framePending', {
    get: () => callbacks.size !== 0 || root.__step !== step,
  });
  root.__resize = (w, h) => {
    root.innerWidth = w;
    root.innerHeight = h;
    windowEvents.dispatchEvent({ type: 'resize' });
  };
  const pointer = (type, x, y) =>
    windowEvents.dispatchEvent({
      type,
      clientX: x,
      clientY: y,
      button: type === 'pointermove' ? -1 : 0,
      pointerId: 1,
      pointerType: 'mouse',
      preventDefault() {},
    });
  root.__pointer = (x, y) => {
    document.dispatchEvent({ type: 'mousemove', clientX: x, clientY: y, preventDefault() {} });
    pointer('pointermove', x, y);
  };
  root.__pointerButton = (x, y, down) => pointer(down ? 'pointerdown' : 'pointerup', x, y);
  root.__pointerCancel = (x, y) => pointer('pointercancel', x, y);
  root.__keyboard = (code, pressed) =>
    windowEvents.dispatchEvent({
      type: pressed ? 'keydown' : 'keyup',
      code,
      repeat: false,
      preventDefault() {},
    });
  root.__blur = () => windowEvents.dispatchEvent({ type: 'blur' });
  // Only an explicit false passes a contact through to the scene. Older
  // adapters returning undefined continue to own the entire gesture.
  const touchEdges = { start: 'pointerdown', move: 'pointermove', end: 'pointerup', cancel: 'pointercancel' };
  root.__touch = (id, phase, x, y) => {
    if (root.__tideHost.touch && root.__tideHost.touch(id, phase, x, y) !== false) return;
    windowEvents.dispatchEvent({
      type: touchEdges[phase],
      clientX: x * root.innerWidth,
      clientY: y * root.innerHeight,
      button: phase === 'move' ? -1 : 0,
      pointerId: id,
      pointerType: 'touch',
      preventDefault() {},
    });
  };
  let connected = false;
  root.__tideHost = {
    native: true,
    samePixels: root.__native?.samePixels,
    pixelPatch: root.__native?.pixelPatch,
    stepParticles: root.__native?.stepParticles,
    panelText: root.__native?.panelText,
    materialPreflight: root.__native?.materialPreflight,
    // Small, bounded alpha masks for the optional UI module. No HTML host required.
    textMask(value, size, maxWidth) {
      if (
        !Number.isInteger(size) ||
        !Number.isInteger(maxWidth) ||
        size < 1 ||
        size > 512 ||
        maxWidth < 1 ||
        maxWidth > 8192
      )
        return null;
      if (!__native.panelFont?.())
        return __native.panelMask?.(String(value), size, maxWidth) ?? null;
      const pad = Math.ceil(size / 4),
        height = size + pad * 2;
      const image = __native.canvas(maxWidth, height);
      const width = Math.min(
        maxWidth,
        Math.ceil(
          image.draw(
            JSON.stringify({
              op: 'fill',
              matrix: [1, 0, 0, 1, 0, 0],
              style: '#fff',
              alpha: 1,
              text: [String(value), 0, pad + size / 2, size, 'left', 'middle', maxWidth],
            }),
          ),
        ),
      );
      if (!width) return null;
      return { width, height, data: image.read(0, 0, width, height) };
    },
    loadImage,
    imageSource,
    decodeTexture(bytes, cancelled) {
      const token = __native.startTextureDecode(bytes);
      return new Promise((resolve, reject) => {
        const poll = () => {
          try {
            const result = __native.pollTextureDecode(token, cancelled(), !__native.render);
            if (result) resolve(result);
            else root.requestAnimationFrame(poll);
          } catch (error) {
            reject(error);
          }
        };
        if (__native.render) root.requestAnimationFrame(poll);
        else Promise.resolve().then(poll);
      });
    },
    decodeGLBImage: (bytes, mime, remaining) => __native.decodeGLBImage(bytes, mime, remaining),
    registerFont: (bytes) => __native.addFont(bytes),
    decodeSample: (bytes) => __native.decodeSample(bytes),
    playSound: (from, to, seconds, volume, pan = 0) =>
      __native.playSound(from, to, seconds, volume, pan),
    sustainSounds: (packet) => __native.sustainSounds?.(packet) ?? false,
    soundStatus: () => __native.soundStatus?.(),
    stopSounds: () => __native.stopSounds(),
    createSimulation: () => __native.createSimulation(),
    init() {},
    connect() {
      // Logic-only runs can initialize games but never own a GPU view.
      if (!__native.render) return { ...__native, adapter: () => 'Headless', free() {} };
      if (connected) throw Error('Only one renderer per native scene is supported');
      if (!__native.renderer_available()) throw Error('Wait for the previous frame to present');
      const lease = {};
      connected = lease;
      return {
        ...__native,
        // A late dispose callback from a previous renderer cannot retire an
        // ID that was reused by a new owner of this host.
        remove(id) {
          if (connected === lease) __native.remove(id);
        },
        target_release(id) {
          if (connected === lease) __native.target_release(id);
        },
        uploadImage: (id, vertices, indices, w, h, source, ...sampling) =>
          source.upload(id, vertices, indices, w, h, ...sampling),
        adapter: () => __native.adapterName,
        free() {
          if (connected !== lease) return;
          connected = false;
          __native.release_renderer();
        },
        sync: (id, slot, world, matrices, colors) =>
          __native.sync(id, slot, Float32Array.from(world), matrices, colors),
        render: (width, height, view, palette) =>
          __native.render(Float32Array.from(view), Float32Array.from(palette)),
      };
    },
  };
})();
