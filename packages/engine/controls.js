// Scripted edges, physical keys and individual fingers share the same fixed-step
// timeline. A source can release only its own press, even with aliased bindings.
export class Input {
  #queue = new Map();
  #held = new Map();
  #pressedThisTick = new Set();
  #presses = new Map();
  #releases = new Map();
  #game;
  #dx = 0;
  #dy = 0;
  #pendingX = 0;
  #pendingY = 0;

  constructor(game) {
    this.#game = game;
    // Only the host and the fixed-step scheduler can consume or clear input.
    this.api = Object.freeze({
      set: this.set.bind(this),
      held: this.held.bind(this),
      pressed: this.pressed.bind(this),
      axis: this.axis.bind(this),
      look: this.look.bind(this),
      drag: this.drag.bind(this),
      on: this.on.bind(this),
      onRelease: this.onRelease.bind(this),
    });
  }

  #live() {
    if (!this.#game) throw Error('Input disposed');
    return this.#game;
  }

  dispose() {
    this.#game = undefined;
    this.#queue.clear();
    this.#held.clear();
    this.#pressedThisTick.clear();
    for (const actions of [this.#presses, this.#releases]) {
      for (const listeners of actions.values()) listeners.clear();
      actions.clear();
    }
    this.#dx = this.#dy = this.#pendingX = this.#pendingY = 0;
  }

  set(action, pressed) {
    this.enqueue(this.#live().tick + 1, [{ action, pressed }]);
  }

  #listen(actions, action, callback) {
    this.#live();
    if (typeof action !== 'string' || !action || typeof callback !== 'function')
      throw TypeError('Expected an input action and callback');
    if (!actions.has(action)) actions.set(action, new Set());
    const listeners = actions.get(action);
    // Each subscription has its own slot, including a rebind inside consume().
    const listener = (event) => callback(event);
    listeners.add(listener);
    return () => {
      if (listeners.delete(listener) && !listeners.size) actions.delete(action);
    };
  }

  on(action, callback) {
    return this.#listen(this.#presses, action, callback);
  }

  onRelease(action, callback) {
    return this.#listen(this.#releases, action, callback);
  }

  held(action) {
    return this.#held.has(action);
  }

  pressed(action) {
    return this.#pressedThisTick.has(action);
  }

  axis() {
    const x = Number(this.held('right')) - Number(this.held('left'));
    const z = Number(this.held('down')) - Number(this.held('up'));
    return x && z ? [x * Math.SQRT1_2, z * Math.SQRT1_2] : [x, z];
  }

  look() {
    return [this.#dx, this.#dy];
  }

  drag(dx, dy) {
    this.#live();
    if (
      !Number.isFinite(dx) ||
      !Number.isFinite(dy) ||
      !Number.isFinite(this.#pendingX + dx) ||
      !Number.isFinite(this.#pendingY + dy)
    )
      throw TypeError('Expected finite drag deltas');
    this.#pendingX += dx;
    this.#pendingY += dy;
  }

  enqueue(next, events) {
    this.#live();
    // An invalid replay batch must not leave its valid prefix in the queue.
    const edges = [];
    for (const { tick = next, action, pressed } of events) {
      if (
        !Number.isSafeInteger(tick) ||
        tick < next ||
        typeof action !== 'string' ||
        !action ||
        typeof pressed !== 'boolean'
      )
        throw new TypeError('Expected a future tick, action and boolean pressed');
      edges.push({ tick, action, pressed });
    }
    for (const { tick, action, pressed } of edges)
      this.edge(undefined, action, pressed, false, tick);
  }

  edge(source, action, pressed, cancelled = false, tick = this.#game.tick + 1) {
    if (!this.#queue.has(tick)) this.#queue.set(tick, []);
    this.#queue.get(tick).push({ source, action, pressed, cancelled });
  }

  // A level can disappear during a press. Retire only that mount's sources
  // immediately, without sending a stray release to the next level.
  unmount(mount) {
    for (const [action, sources] of this.#held) {
      for (const source of sources) if (source?.mount === mount) sources.delete(source);
      if (!sources.size) this.#held.delete(action);
    }
  }

  reset(stopping) {
    // Keep explicit replay events. Host events always target the next tick.
    const next = this.#game.tick + 1;
    const events = this.#queue.get(next);
    if (events)
      this.#queue.set(
        next,
        events.filter((event) => event.source === undefined),
      );
    this.#pendingX = this.#pendingY = 0;
    if (stopping) this.#dx = this.#dy = 0;
    for (const [action, sources] of this.#held) {
      for (const source of sources) {
        if (source === undefined) continue;
        if (stopping) sources.delete(source);
        else this.edge(source, action, false, true);
      }
      if (!sources.size) this.#held.delete(action);
    }
  }

  consume(tick) {
    this.#pressedThisTick.clear();
    this.#dx = this.#pendingX;
    this.#dy = this.#pendingY;
    this.#pendingX = this.#pendingY = 0;
    const events = this.#queue.get(tick);
    if (!events) return;
    this.#queue.delete(tick);
    for (const { source, action, pressed, cancelled } of events) {
      if (!this.#game) break;
      if (source?.mount?.removed) continue;
      const sources = this.#held.get(action);
      if (pressed) {
        if (sources) {
          sources.add(source);
          continue;
        }
        this.#held.set(action, new Set([source]));
        this.#pressedThisTick.add(action);
      } else {
        if (!sources?.delete(source) || sources.size) continue;
        this.#held.delete(action);
      }
      // An action can switch levels. Skip removed listeners and don't deliver
      // the same edge to listeners installed during the switch.
      const listeners = (pressed ? this.#presses : this.#releases).get(action);
      if (!listeners) continue;
      const event = { tick, action, pressed };
      if (!pressed) event.cancelled = cancelled;
      Object.freeze(event);
      for (const fn of [...listeners]) {
        if (!listeners.has(fn)) continue;
        const result = fn(event);
        if (typeof result?.then === 'function') {
          Promise.resolve(result).catch(() => {});
          throw TypeError('Expected a synchronous input callback');
        }
      }
    }
  }
}

const phases = {
  pointerdown: 'start',
  pointermove: 'move',
  pointerup: 'end',
  pointercancel: 'cancel',
  lostpointercapture: 'cancel',
};

// Each finger keeps its original role until release. A mouse can drag on
// either side when look is enabled, leaving the keyboard free for movement.
function gestures(input, ui, { touch, panelInput, look }) {
  const contacts = new Map();
  const scene = Symbol('unclaimed pointer');
  let stick, view;
  let retired = false;
  function move(source, dx, dy, cancelled = false) {
    const directions = { left: dx < -0.04, right: dx > 0.04, up: dy < -0.04, down: dy > 0.04 };
    for (const [action, pressed] of Object.entries(directions)) {
      if (pressed === !!source[action]) continue;
      source[action] = pressed;
      input.edge(source, action, pressed, cancelled);
    }
  }
  function send(id, phase, x, y, mouse = false, forward = false) {
    if (retired) return;
    const point = contacts.get(id);
    if (phase === 'start') {
      if (point && !point.mount?.removed) return;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return;
      const hit = panelInput && ui.buttonAt(x, y);
      if (hit) {
        input.edge(hit, hit.action, true);
        if (!hit.hold) input.edge(hit, hit.action, false);
        contacts.set(id, hit);
      } else if (look && (mouse || x >= 0.5)) {
        if (!view) contacts.set(id, (view = { x, y }));
      } else if (touch && x < 0.5) {
        if (!stick) contacts.set(id, (stick = { x, y }));
      } else if (touch) {
        const button = { action: 'interact' };
        contacts.set(id, button);
        input.edge(button, button.action, true);
      } else if (forward) {
        // A panel-only game can still pick objects in the scene. Keep that
        // finger on the pointer path even if it later crosses a button.
        contacts.set(id, scene);
        return false;
      }
      return;
    }
    if (!point) return;
    if (point === scene) {
      if (phase === 'end' || phase === 'cancel') contacts.delete(id);
      return false;
    }
    if ((phase === 'move' || phase === 'end') && Number.isFinite(x) && Number.isFinite(y)) {
      if (point === view) {
        input.drag(x - point.x, y - point.y);
        point.x = x;
        point.y = y;
      } else if (point === stick && phase === 'move') move(stick, x - stick.x, y - stick.y);
    }
    if (phase !== 'end' && phase !== 'cancel') return;
    contacts.delete(id);
    if (point === stick) {
      move(stick, 0, 0, phase === 'cancel');
      stick = undefined;
    } else if (point === view) view = undefined;
    else if (point.hold !== false) input.edge(point, point.action, false, phase === 'cancel');
  }
  function reset(stopping = false) {
    retired ||= stopping;
    contacts.clear();
    stick = view = undefined;
  }
  // Window listeners already receive unclaimed events. Only the direct
  // adapter needs to request dispatch and retain the contact for that path.
  const routeTouch = (id, phase, x, y) => send(id, phase, x, y, false, true);
  return { send, routeTouch, reset, active: (id) => contacts.has(id) };
}

export function attachControls(game, options, input) {
  const keys = {
    __proto__: null,
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
    Space: 'jump',
    KeyE: 'interact',
    KeyR: 'restart',
    ...options.keys,
  };
  const host = globalThis.__tideHost;
  const surface = game.renderer.domElement;
  const pad =
    options.touch || options.look || options.panelInput
      ? gestures(input, options.panelInput ? game.ui : undefined, options)
      : null;
  const canvas = pad && !host?.native && surface?.addEventListener ? surface : null;
  const previous = canvas?.style?.touchAction;
  let detached = false;
  const key = (event) => {
    if (detached) return;
    const action = keys[event.code];
    if (!action || event.repeat || globalThis.document?.hidden) return;
    event.preventDefault?.();
    input.edge(event.code, action, event.type === 'keydown');
  };
  const blur = () => {
    if (detached) return;
    pad?.reset();
    input.reset(false);
  };
  const visibility = () => {
    if (globalThis.document.hidden) blur();
  };
  const bindings = { keydown: key, keyup: key, blur, pagehide: blur };
  const pointer = (event, type = event.type) => {
    if (detached || globalThis.document?.hidden) return;
    const mouse = event.pointerType === 'mouse';
    const id = mouse ? 'mouse' : (event.pointerId ?? 1);
    const phase = phases[type];
    if (phase === 'start' ? event.button > 0 : !pad.active(id)) return;
    const { left, top, width, height } = surface.getBoundingClientRect();
    if (!width || !height || phase === 'cancel') {
      pad.send(id, 'cancel');
      return;
    }
    if (phase === 'start' && canvas && event.isTrusted !== false && event.target === canvas)
      canvas.setPointerCapture?.(event.pointerId);
    pad.send(id, phase, (event.clientX - left) / width, (event.clientY - top) / height, mouse);
  };
  if (pad) {
    if (host) host.touch = pad.routeTouch;
    if (canvas?.style) canvas.style.touchAction = 'none';
    for (const type of Object.keys(phases)) {
      canvas?.addEventListener(type, pointer);
      // Native mouse input arrives at the window. On the Web a canvas event
      // bubbles here too, so skip it even for one-shot buttons.
      bindings[type] = (event) => {
        // Native touch has already been routed by host.touch before the
        // window receives an unclaimed pointer. Mouse input still starts here.
        if (host?.native && event.pointerType === 'touch' && host.touch === pad.routeTouch) return;
        if (canvas && event.target === canvas) return;
        if (type === 'pointerdown' && canvas && event.target !== globalThis) return;
        pointer(event, type);
      };
    }
  }
  for (const [type, fn] of Object.entries(bindings)) globalThis.addEventListener?.(type, fn);
  globalThis.document?.addEventListener?.('visibilitychange', visibility);
  return () => {
    if (detached) return;
    detached = true;
    for (const [type, fn] of Object.entries(bindings)) globalThis.removeEventListener?.(type, fn);
    globalThis.document?.removeEventListener?.('visibilitychange', visibility);
    if (canvas) {
      for (const type of Object.keys(phases)) canvas.removeEventListener(type, pointer);
      if (canvas.style) canvas.style.touchAction = previous;
    }
    if (host && pad && host.touch === pad.routeTouch) delete host.touch;
    pad?.reset(true);
    input.reset(true);
  };
}
