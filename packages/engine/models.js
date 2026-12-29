import { AnimationClip, AnimationMixer, LoopOnce, LoopRepeat } from '@tide3d/three';

// Every load owns one decoded graph. Capture the imported resources before
// user code attaches other objects or swaps a material on an imported mesh.
function importedResources(root) {
  const owned = new Set();
  root.traverse((node) => {
    if (node.geometry) owned.add(node.geometry);
    if (node.skeleton) owned.add(node.skeleton);
    for (const material of [node.material].flat()) {
      if (!material || owned.has(material)) continue;
      owned.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) owned.add(value);
    }
  });
  return owned;
}

const record = (value) => value && typeof value === 'object' && !Array.isArray(value);

function findClip(animations, name) {
  const clip = animations.find((clip) => clip.name === name);
  if (!clip) throw new RangeError('Unknown animation ' + name);
  return clip;
}

// clipAction caches by clip and root. Give overlapping playbacks independent
// clocks and loop modes without copying their keyframes.
function alias(clip) {
  return new AnimationClip(clip.name, clip.duration, clip.tracks, clip.blendMode);
}

// Validate the whole table before replacing an existing playback owner.
function animationPlan(animations, table, { initial, fade = 0.1, onMarker } = {}) {
  if (!record(table)) throw TypeError('Expected a table of animation states');
  if (onMarker !== undefined && typeof onMarker !== 'function')
    throw TypeError('Expected an onMarker callback');
  if (!Number.isFinite(fade) || fade < 0) throw RangeError('Expected fade in seconds');
  const states = new Map();
  const used = new Set();
  for (const [name, value] of Object.entries(table)) {
    const state = typeof value === 'string' ? { clip: value } : value;
    if (!name.trim() || !record(state) || typeof state.clip !== 'string')
      throw TypeError('Expected an animation clip for state "' + name + '"');
    const { once = false, speed = 1, priority = 0, fade: blend = fade, markers = {} } = state;
    if (typeof once !== 'boolean' || !record(markers))
      throw TypeError('Expected boolean once and named markers in state ' + name);
    if (!Number.isFinite(speed) || speed <= 0 || !Number.isFinite(priority))
      throw RangeError('Expected positive speed and finite priority in state ' + name);
    if (!Number.isFinite(blend) || blend < 0)
      throw RangeError('Expected nonnegative fade in state ' + name);
    const events = Object.entries(markers);
    for (const [marker, position] of events) {
      if (!marker.trim() || !Number.isFinite(position) || position < 0 || position > 1)
        throw RangeError('Expected marker progress in [0,1] for ' + name + '.' + marker);
    }
    events.sort((a, b) => a[1] - b[1]);
    let clip = findClip(animations, state.clip);
    if (!Number.isFinite(clip.duration) || clip.duration <= 0)
      throw RangeError('Expected a positive animation duration for ' + clip.name);
    if (used.has(clip)) clip = alias(clip);
    else used.add(clip);
    states.set(name, { name, clip, once, speed, priority, fade: blend, events });
    if (!once && initial === undefined) initial = name;
  }
  const base = states.get(initial);
  if (!base || base.once)
    throw RangeError('Expected a looping initial animation state: ' + initial);
  return { states, base, onMarker };
}

function startAnimator(mixer, { states, base, onMarker }, stop) {
  let current,
    progress = 0;
  const fading = new Map();

  function enter(state) {
    const fade = current ? state.fade : 0;
    let action = mixer.clipAction(state.clip);
    // Re-entering a state while it fades out must not rewind the visible pose.
    // Keep at most two actions per state even under rapid repeated changes.
    if (fade && action.isScheduled()) {
      const other = mixer.clipAction((state.alternate ??= alias(state.clip)));
      if (!other.isScheduled() || other.getEffectiveWeight() < action.getEffectiveWeight())
        action = other;
    }
    // Preserve the current mixture if another transition interrupts a fade.
    // Three's fadeOut() by itself starts at full weight.
    if (current) fading.set(current.action, 0);
    const start = action.isScheduled() ? action.getEffectiveWeight() : 0;
    for (const previous of fading.keys()) {
      const weight = previous.getEffectiveWeight();
      if (fade && weight && previous !== action) fading.set(previous, weight);
      else {
        previous.stop();
        fading.delete(previous);
      }
    }
    action.reset().setLoop(state.once ? LoopOnce : LoopRepeat, state.once ? 1 : Infinity);
    action.clampWhenFinished = state.once;
    action
      .setEffectiveTimeScale(state.speed)
      .setEffectiveWeight(fading.size ? start : 1)
      .play();
    current = { state, action, start, elapsed: 0 };
    progress = 0;
    mixer.update(0);
  }

  function tick({ delta }) {
    if (!stop || !delta) return;
    const playing = current;
    const { state, action, start, elapsed } = playing;
    playing.elapsed += delta;
    if (fading.size) {
      const fraction = Math.min(1, playing.elapsed / state.fade);
      action.setEffectiveWeight(start + (1 - start) * fraction);
      for (const [previous, weight] of fading) {
        if (fraction === 1) previous.stop();
        else previous.setEffectiveWeight(weight * (1 - fraction));
      }
      if (fraction === 1) fading.clear();
    }
    const before = action.time;
    mixer.update(delta);
    const duration = state.clip.duration;
    progress = action.time / duration;
    // Deliver notifications after Three has applied the pose. A callback is
    // free to change state, retire this level or replace the entire animator.
    if (onMarker && state.events.length) {
      const loops = state.once ? 0 : Math.floor((before + delta * state.speed) / duration);
      if (!Number.isSafeInteger(loops))
        throw RangeError('Animation loop overflow in ' + state.name);
      for (let cycle = 0; cycle <= loops; cycle++) {
        for (const [marker, position] of state.events) {
          if (!cycle && elapsed && position <= before / duration) continue;
          if (cycle === loops && position > progress) break;
          onMarker({ state: state.name, marker, progress: position });
          if (!stop || current !== playing) return;
        }
      }
    }
    if (state.once && action.paused) enter(base);
  }

  function lookup(name, once) {
    const state = states.get(name);
    if (!state || state.once !== once)
      throw RangeError(
        'Expected a ' + (once ? 'one-shot' : 'looping') + ' animation state: ' + name,
      );
    return state;
  }

  enter(base);
  return {
    tick,
    get clip() {
      return current.state.clip.name;
    },
    retire() {
      stop = onMarker = undefined;
      // A retired handle may still be inspected. Drop references back to the
      // mixer and scene without changing its last reported state or progress.
      mixer = current.action = undefined;
      states.clear();
      fading.clear();
    },
    handle: {
      get state() {
        return current.state.name;
      },
      get base() {
        return base.name;
      },
      get progress() {
        return progress;
      },
      set(name) {
        if (!stop || name === base.name) return false;
        base = lookup(name, false);
        if (!current.state.once) enter(base);
        return true;
      },
      trigger(name) {
        if (!stop) return false;
        const next = lookup(name, true);
        if (current.state.once && next.priority <= current.state.priority) return false;
        enter(next);
        return true;
      },
      dispose() {
        stop?.();
      },
    },
  };
}

export class Models {
  #game;
  constructor(game) {
    this.#game = game;
  }

  async load(source) {
    if (!(source instanceof ArrayBuffer || source instanceof Uint8Array)) {
      throw new TypeError('Expected GLB bytes');
    }
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
    if (
      bytes.length < 12 ||
      new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 0x46546c67
    )
      throw new TypeError('Expected a GLB file');
    const host = globalThis.__tideHost;
    if (!host?.parseGLB) throw new Error('TIDE_MISSING_GLTF: use a game host with parseGLB()');
    const buffer =
      bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer;
    const { scene, animations } = await host.parseGLB(buffer);
    const owned = importedResources(scene);
    const mixer = new AnimationMixer(scene);
    const subscribe = (tick) => this.#game.onTick(tick);
    let action,
      animator,
      disposed = false,
      unsubscribe;
    return {
      scene,
      animations,
      get current() {
        return animator?.clip ?? action?.getClip().name;
      },
      animator(states, options) {
        if (disposed) throw new Error('Model disposed');
        const plan = animationPlan(animations, states, options);
        this.stop();
        animator = startAnimator(mixer, plan, () => this.stop());
        unsubscribe = subscribe(animator.tick);
        return animator.handle;
      },
      play(name, { fade = 0.1 } = {}) {
        if (disposed) throw new Error('Model disposed');
        if (!Number.isFinite(fade) || fade < 0) throw new RangeError('Expected fade in seconds');
        const clip = findClip(animations, name);
        if (animator) this.stop();
        if (clip === action?.getClip()) return this;
        const previous = action;
        action = mixer.clipAction(clip).reset().play();
        if (previous) {
          if (fade) action.crossFadeFrom(previous, fade, false);
          else previous.stop();
        }
        mixer.update(0);
        unsubscribe ??= subscribe(({ delta }) => mixer.update(delta));
        return this;
      },
      stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        mixer.stopAllAction();
        if (animator) {
          animator.retire();
          animator = undefined;
          mixer.uncacheRoot(scene);
        }
        action = undefined;
        return this;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        this.stop();
        mixer.uncacheRoot(scene);
        scene.removeFromParent();
        for (const resource of owned) resource.dispose();
        owned.clear();
      },
    };
  }
}
