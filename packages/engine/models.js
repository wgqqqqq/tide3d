import {
  AnimationClip,
  AnimationMixer,
  LoopOnce,
  LoopRepeat,
  PropertyBinding,
} from '@tide3d/three';

// Every load owns one decoded graph. Capture the imported resources before
// user code attaches other objects or swaps a material on an imported mesh.
function importedResources(root) {
  const owned = new Set();
  root.traverse((node) => {
    if (node.geometry) owned.add(node.geometry);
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
function alias(clip, tracks = clip.tracks) {
  return new AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
}

// Validate the whole table before replacing an existing playback owner.
function animationPlan(animations, bone, table, { initial, fade = 0.1, onMarker } = {}) {
  if (!record(table)) throw TypeError('Expected a table of animation states');
  if (onMarker !== undefined && typeof onMarker !== 'function')
    throw TypeError('Expected an onMarker callback');
  if (!Number.isFinite(fade) || fade < 0) throw RangeError('Expected fade in seconds');
  const states = new Map();
  const overlays = [];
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
    const clip = findClip(animations, state.clip);
    if (!Number.isFinite(clip.duration) || clip.duration <= 0)
      throw RangeError('Expected a positive animation duration for ' + clip.name);
    const plan = { name, clip, once, speed, priority, fade: blend, events };
    if (state.mask !== undefined) {
      if (!once) throw RangeError('Expected a one-shot for mask in state ' + name);
      const names = new Set();
      bone(state.mask).traverse((node) => {
        if (node.isBone) names.add(node.name);
      });
      // GLTFLoader names the target directly. Keep only keyed joints, so
      // sparse overlays leave unkeyed properties under locomotion control.
      const tracks = clip.tracks.filter((t) =>
        names.has(PropertyBinding.parseTrackName(t.name).nodeName),
      );
      if (!tracks.length) throw RangeError('No animation tracks for mask ' + state.mask);
      plan.targets = new Set(tracks.map((track) => track.name));
      plan.parts = [{ clip: alias(clip, tracks) }];
      overlays.push(plan);
    }
    states.set(name, plan);
    if (!once && initial === undefined) initial = name;
  }
  const base = states.get(initial);
  if (!base || base.once)
    throw RangeError('Expected a looping initial animation state: ' + initial);
  // Partition by track coverage once. Each group has its own normalised
  // weight in Three's mixer, but shares keyframes and playback time.
  for (const state of states.values()) {
    if (state.parts) continue;
    if (!overlays.length || !state.clip.tracks.length) {
      state.parts = [{ clip: alias(state.clip) }];
      continue;
    }
    const groups = new Map();
    for (const track of state.clip.tracks) {
      const key = overlays.map((layer) => +layer.targets.has(track.name)).join('');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(track);
    }
    state.parts = [...groups.values()].map((tracks) => ({
      clip: alias(state.clip, tracks),
      target: tracks[0].name,
    }));
  }
  return { states, base, onMarker };
}

// A channel blends its own active takes. The optional upper channel fades
// to silence, allowing the lower channel to keep its clock throughout.
function channel(mixer) {
  const active = new Set();
  let current, elapsed, fade;
  return {
    active,
    get current() {
      return current;
    },
    enter(state, seconds = state?.fade ?? 0) {
      elapsed = 0;
      fade = seconds;
      for (const take of active) take.start = take.weight;
      current = undefined;
      if (state) {
        // Alternate between two takes when re-entering during a fade.
        const create = (alternate) => ({
          state,
          weight: 0,
          actions: state.parts.map(({ clip }) => mixer.clipAction(alternate ? alias(clip) : clip)),
        });
        let take = (state.first ??= create(false));
        if (active.has(take)) {
          const other = (state.second ??= create(true));
          if (other.weight < take.weight) take = other;
        }
        for (const action of take.actions) {
          action.reset().setLoop(state.once ? LoopOnce : LoopRepeat, state.once ? 1 : Infinity);
          action.clampWhenFinished = state.once;
          action.setEffectiveTimeScale(state.speed).play();
        }
        take.start = take.weight;
        current = take;
        active.add(take);
      }
      this.advance(0);
    },
    advance(delta) {
      elapsed += delta;
      const fraction = fade ? Math.min(1, elapsed / fade) : 1;
      for (const take of active) {
        take.weight = take.start * (1 - fraction) + (take === current ? fraction : 0);
        if (!take.weight && take !== current) {
          for (const action of take.actions) action.stop();
          active.delete(take);
        }
      }
    },
    apply(upper) {
      for (const { actions, weight, state } of active) {
        for (let i = 0; i < actions.length; i++) {
          let uncovered = 1;
          if (upper) {
            const target = state.parts[i].target;
            for (const layer of upper.active) {
              if (layer.state.targets.has(target)) uncovered -= layer.weight;
            }
          }
          actions[i].setEffectiveWeight(weight * Math.max(0, uncovered));
        }
      }
    },
  };
}

function startAnimator(mixer, { states, base, onMarker }, stop) {
  let body = channel(mixer),
    upper = channel(mixer);
  let current,
    progress = 0;

  function sample(delta) {
    upper.apply();
    body.apply(upper);
    mixer.update(delta);
  }

  function enter(state) {
    if (state.targets) {
      if (body.current.state.once) body.enter(base, state.fade);
      upper.enter(state);
    } else {
      upper.enter(undefined, state.fade);
      body.enter(state, current ? state.fade : 0);
    }
    current = { state, elapsed: 0 };
    progress = 0;
    sample(0);
  }

  function tick({ delta }) {
    if (!stop || !delta) return;
    const playing = current;
    const { state, elapsed } = playing;
    const action = (upper.current ?? body.current).actions[0];
    playing.elapsed += delta;
    const before = action.time;
    body.advance(delta);
    upper.advance(delta);
    sample(delta);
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
    if (state.once && action.paused) {
      if (!state.targets) enter(base);
      else {
        upper.enter(undefined, state.fade);
        current = { state: base, elapsed: playing.elapsed };
        progress = body.current.actions[0].time / base.clip.duration;
        sample(0);
      }
    }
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
      mixer = body = upper = undefined;
      current = { state: { name: current.state.name } };
      base = { name: base.name };
      states.clear();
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
        if (upper.current) {
          body.enter(base);
          sample(0);
        } else if (!current.state.once) enter(base);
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
    const owner = { shared: importedResources(scene), instances: 0 };
    return modelInstance(scene, animations, owner, (tick) => this.#game.onTick(tick));
  }
}

// Object3D.clone() alone keeps SkinnedMesh bound to the original bones.
// Copy only imported children so attachments and their lifetimes stay local.
function duplicateRig(root, imported) {
  const nodes = new Map();
  const copy = (node) => {
    const clone = node.clone(false);
    nodes.set(node, clone);
    for (const child of node.children) if (imported.has(child)) clone.add(copy(child));
    return clone;
  };
  const scene = copy(root);
  const skeletons = new Map();
  for (const [node, clone] of nodes) {
    if (!node.isSkinnedMesh) continue;
    const source = node.skeleton;
    if (!skeletons.has(source)) {
      const rig = source.clone();
      rig.bones = source.bones.map((bone) => {
        const local = nodes.get(bone);
        if (!local) throw Error('Cannot clone a skeleton with bones outside the model');
        return local;
      });
      rig.boneInverses = source.boneInverses.map((matrix) => matrix.clone());
      skeletons.set(source, rig);
    }
    clone.bind(skeletons.get(source), node.bindMatrix);
  }
  return scene;
}

function modelInstance(scene, animations, owner, subscribe) {
  owner.instances++;
  const mixer = new AnimationMixer(scene);
  const mounts = new Set();
  const bones = new Map(),
    imported = new WeakSet(),
    skeletons = new Set();
  scene.traverse((node) => {
    imported.add(node);
    if (node.skeleton) skeletons.add(node.skeleton);
    if (node.isBone && node.name) bones.set(node.name, node);
  });
  const bone = (name) => {
    if (disposed) throw new Error('Model disposed');
    const target = bones.get(name);
    if (!target) throw RangeError('Unknown bone ' + name);
    return target;
  };
  let action,
    animator,
    disposed = false,
    unsubscribe;
  return {
    scene,
    animations,
    bone,
    clone() {
      if (disposed) throw new Error('Model disposed');
      return modelInstance(duplicateRig(scene, imported), animations, owner, subscribe);
    },
    mount(name, object) {
      const target = bone(name);
      if (!object?.isObject3D) throw TypeError('Expected an Object3D to mount');
      for (let node = target; node; node = node.parent) {
        if (node === object) throw RangeError('Cannot mount an ancestor');
      }
      target.add(object);
      const release = () => {
        object.removeEventListener('removed', release);
        mounts.delete(handle);
      };
      const handle = {
        dispose() {
          if (mounts.has(handle)) target.remove(object);
        },
      };
      object.addEventListener('removed', release);
      mounts.add(handle);
      return handle;
    },
    get current() {
      return animator?.clip ?? action?.getClip().name;
    },
    animator(states, options) {
      if (disposed) throw new Error('Model disposed');
      const plan = animationPlan(animations, bone, states, options);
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
      for (const handle of mounts) handle.dispose();
      bones.clear();
      scene.removeFromParent();
      for (const skeleton of skeletons) skeleton.dispose();
      skeletons.clear();
      if (--owner.instances === 0) {
        for (const resource of owner.shared) resource.dispose();
        owner.shared.clear();
      }
    },
  };
}
