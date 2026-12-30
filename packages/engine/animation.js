import {
  AnimationClip,
  AnimationMixer,
  LoopOnce,
  LoopRepeat,
  PropertyBinding,
  Quaternion,
  Vector3,
} from '@tide3d/three';

import { claimPosition, checkPosition, releasePosition } from './position-owner.js';
import { disposeAll } from './resource.js';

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
function animationPlan(animations, bone, table, { initial, fade = 0.1, onMarker, onFinish } = {}) {
  if (!record(table)) throw TypeError('Expected a table of animation states');
  if (onMarker !== undefined && typeof onMarker !== 'function')
    throw TypeError('Expected an onMarker callback');
  if (onFinish !== undefined && typeof onFinish !== 'function')
    throw TypeError('Expected an onFinish callback');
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
    if (
      state.layer !== undefined &&
      (typeof state.layer !== 'string' || !state.layer.trim() || state.mask === undefined)
    )
      throw TypeError('Expected a named layer with a bone mask in state ' + name);
    if (state.mask !== undefined) {
      plan.layer = state.layer ?? '';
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
      plan.tracks = tracks;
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
    if (!overlays.length || !state.clip.tracks.length) {
      state.parts = [{ clip: alias(state.clip) }];
      continue;
    }
    const groups = new Map();
    for (const track of state.tracks ?? state.clip.tracks) {
      const key = overlays.map((layer) => +layer.targets.has(track.name)).join('');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(track);
    }
    state.parts = [...groups.values()].map((tracks) => ({
      clip: alias(state.clip, tracks),
      target: tracks[0].name,
    }));
  }
  return { states, base, onMarker, onFinish };
}

// Each channel blends its own takes while other channels keep their clocks.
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
    apply(higher) {
      for (const { actions, weight, state } of active) {
        for (let i = 0; i < actions.length; i++) {
          let uncovered = 1;
          const target = state.parts[i].target;
          for (const upper of higher) {
            let covered = 0;
            for (const layer of upper.active) {
              if (layer.state.targets.has(target)) covered += layer.weight;
            }
            uncovered *= Math.max(0, 1 - covered);
          }
          actions[i].setEffectiveWeight(weight * uncovered);
        }
      }
    },
  };
}

// Partitioning by track coverage lets every layer replace only the curves it
// keys, even when a hand action and an upper-body action overlap during fades.
function startAnimator(mixer, { states, base, onMarker, onFinish }, stop, resetReach) {
  const layers = new Map();
  for (const state of states.values()) {
    if (state.targets && !layers.has(state.layer)) layers.set(state.layer, channel(mixer));
  }
  let body = channel(mixer);
  const channels = [body, ...layers.values()];
  for (const [i, c] of channels.entries()) c.higher = channels.slice(i + 1);
  let serial = 0,
    lastName,
    lastProgress;
  function foreground() {
    let front = body.current;
    for (const c of layers.values()) {
      if (c.current && (!front.state.targets || c.current.serial > front.serial)) front = c.current;
    }
    return front;
  }

  function sample(delta) {
    for (const c of channels) c.apply(c.higher);
    mixer.update(delta);
  }
  function enter(c, state, seconds) {
    // AnimationMixer snapshots the original pose as each binding starts.
    // Never leave a procedural correction in that permanent baseline.
    resetReach();
    c.enter(state, seconds);
    if (state) {
      c.current.serial = ++serial;
      c.current.started = false;
    }
  }
  function progress(take) {
    return take.actions[0].time / take.state.clip.duration;
  }
  function tick(delta) {
    if (!stop || !delta) return;
    resetReach();
    for (const c of channels) {
      if (c.current) {
        c.before = c.current.actions[0].time;
        c.serial = c.current.serial;
      } else c.serial = 0;
      c.advance(delta);
    }
    sample(delta);
    // Deliver callbacks only for the takes that ran this tick. A notification
    // may interrupt another layer or replace the animator, even mid-dispatch.
    const suppressBase = !!layers.get('')?.current;
    for (const c of channels) {
      if (!stop) return;
      const take = c.current;
      if (!take || take.serial !== c.serial) continue;
      const { state, started } = take;
      take.started = true;
      if (c === body && suppressBase) continue;
      if (onMarker && state.events.length) {
        const duration = state.clip.duration;
        const loops = state.once ? 0 : Math.floor((c.before + delta * state.speed) / duration);
        if (!Number.isSafeInteger(loops))
          throw RangeError('Animation loop overflow in ' + state.name);
        markers: for (let cycle = 0; cycle <= loops; cycle++) {
          for (const [marker, position] of state.events) {
            if (!cycle && started && position <= c.before / duration) continue;
            if (cycle === loops && position > progress(take)) break;
            onMarker({ state: state.name, marker, progress: position });
            if (!stop) return;
            if (c.current?.serial !== c.serial || (c === body && layers.get('')?.current))
              break markers;
          }
        }
      }
      if (c.current?.serial === c.serial && state.once && take.actions[0].paused) {
        if (state.targets) enter(c, undefined, state.fade);
        else enter(body, base);
        sample(0);
        onFinish?.(state.name);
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

  enter(body, base, 0);
  sample(0);
  return {
    tick,
    get clip() {
      return foreground().state.clip.name;
    },
    retire() {
      lastName = foreground().state.name;
      lastProgress = progress(foreground());
      stop = onMarker = onFinish = resetReach = undefined;
      mixer = body = undefined;
      base = { name: base.name };
      states.clear();
      channels.length = 0;
      layers.clear();
    },
    handle: {
      get state() {
        return stop ? foreground().state.name : lastName;
      },
      get base() {
        return base.name;
      },
      get progress() {
        return stop ? progress(foreground()) : lastProgress;
      },
      progressOf(name) {
        for (const c of channels) if (c.current?.state.name === name) return progress(c.current);
        return undefined;
      },
      set(name) {
        if (!stop || name === base.name) return false;
        base = lookup(name, false);
        if (!body.current.state.once) {
          enter(body, base);
          sample(0);
        }
        return true;
      },
      trigger(name) {
        if (!stop) return false;
        const next = lookup(name, true);
        const target = next.targets ? layers.get(next.layer) : body;
        for (const c of channels) {
          if (next.targets && c !== target && c !== body) continue;
          const active = c.current?.state;
          if (active?.once && next.priority <= active.priority) return false;
        }
        if (next.targets) {
          if (body.current.state.once) enter(body, base, next.fade);
        } else {
          for (const c of layers.values()) enter(c, undefined, next.fade);
        }
        enter(target, next);
        sample(0);
        return true;
      },
      dispose() {
        stop?.();
      },
    },
  };
}

// Rotate a joint in its parent's frame. World-space segment lengths remain
// invariant for ordinary rigs with uniform scale.
function rotateJoint(joint, from, to, corrections) {
  const inverse = joint.parent.getWorldQuaternion(new Quaternion()).invert();
  const rotation = new Quaternion().setFromUnitVectors(
    from.normalize().applyQuaternion(inverse),
    to.normalize().applyQuaternion(inverse),
  );
  if (!corrections.has(joint)) corrections.set(joint, joint.quaternion.clone());
  joint.quaternion.premultiply(rotation).normalize();
}

function solveReach(end, target, { pole } = {}, corrections) {
  const finite = (p) => p?.isVector3 && [p.x, p.y, p.z].every(Number.isFinite);
  if (!finite(target) || (pole !== undefined && !finite(pole)))
    throw TypeError('Expected a finite Vector3 target and optional pole');
  const middle = end.parent,
    root = middle?.parent;
  if (!root?.isBone || !middle.isBone || !root.parent)
    throw RangeError('Expected a chain of three bones ending at ' + end.name);
  const a = root.getWorldPosition(new Vector3());
  const b = middle.getWorldPosition(new Vector3());
  const c = end.getWorldPosition(new Vector3());
  const upper = a.distanceTo(b),
    lower = b.distanceTo(c);
  if (!(upper > 1e-8 && lower > 1e-8))
    throw RangeError('Expected positive limb lengths at ' + end.name);
  const axis = target.clone().sub(a);
  const distance = axis.length();
  if (distance === 0) axis.copy(c).sub(a);
  if (axis.lengthSq() === 0) axis.copy(b).sub(a);
  axis.normalize();
  const near = Math.abs(upper - lower),
    far = upper + lower;
  const length = Math.min(far, Math.max(near, distance));
  const toward = (pole ?? b).clone().sub(a);
  toward.addScaledVector(axis, -toward.dot(axis));
  if (toward.lengthSq() < 1e-14) {
    toward.set(0, 1, 0);
    if (Math.abs(axis.y) > 0.9) toward.set(1, 0, 0);
    toward.addScaledVector(axis, -toward.dot(axis));
  }
  // Law of cosines gives the elbow projection onto the target line.
  const x = length === 0 ? 0 : (upper * upper - lower * lower + length * length) / (2 * length);
  const y = Math.sqrt(Math.max(0, upper * upper - x * x));
  const elbow = axis.clone().multiplyScalar(x).addScaledVector(toward.normalize(), y);
  rotateJoint(root, b.sub(a), elbow, corrections);
  const pivot = middle.getWorldPosition(b);
  const goal = axis.multiplyScalar(length).add(a);
  rotateJoint(middle, end.getWorldPosition(c).sub(pivot), goal.sub(pivot), corrections);
  end.updateWorldMatrix(true, true);
  return distance >= near && distance <= far;
}

// Validate the write set before interrupting a previous take. The retained
// mixer may reactivate any state during a crossfade, so reserve the whole
// state table until it is retired. Plain play() retains only fading clips.
function positionTargets(root, tracks) {
  const targets = new Set();
  for (const track of tracks) {
    const { nodeName, objectName, objectIndex, propertyName } = PropertyBinding.parseTrackName(
      track.name,
    );
    if (propertyName !== 'position') continue;
    let node = PropertyBinding.findNode(root, nodeName);
    if (objectName === 'bones') {
      node = node?.skeleton?.getBoneByName(objectIndex) ?? node?.skeleton?.bones[objectIndex];
    } else if (objectName) {
      node = node?.[objectName];
      if (objectIndex !== undefined) node = node?.[objectIndex];
    }
    if (!node?.isObject3D) throw Error('Missing position target for ' + track.name);
    targets.add(node);
  }
  return targets;
}

const playing = new WeakMap();

export class AnimationPlayer {
  #mixer;
  #subscribe;
  #unsubscribe;
  #generation = 0;
  #disposed = false;
  #advancing = false;
  #stopping = false;
  #bones = new Map();
  #mounts = new Set();
  #corrections = new Map();
  #positions = new Set();
  #loops = new Map();
  #loop;
  #animator;

  constructor(scene, animations, subscribe) {
    if (!scene?.isObject3D || !Array.isArray(animations))
      throw TypeError('Expected an Object3D and animation clips');
    if (subscribe !== undefined && typeof subscribe !== 'function')
      throw TypeError('Expected a sample subscription function');
    Object.defineProperties(this, {
      scene: { value: scene, enumerable: true },
      animations: { value: animations, enumerable: true },
    });
    this.#subscribe = subscribe;
    scene.traverse((node) => {
      if (node.isBone && node.name) this.#bones.set(node.name, node);
    });
  }
  #live() {
    if (this.#disposed) throw Error('Animation player disposed');
    if (this.#stopping) throw Error('Animation player is stopping');
  }
  bone(name) {
    this.#live();
    const target = this.#bones.get(name);
    if (!target) throw RangeError('Unknown bone ' + name);
    return target;
  }
  reach(name, target, options) {
    return solveReach(this.bone(name), target, options, this.#corrections);
  }
  resetReach() {
    try {
      for (const [joint, original] of this.#corrections) joint.quaternion.copy(original);
    } finally {
      this.#corrections.clear();
    }
  }
  mount(name, object) {
    const target = this.bone(name);
    if (!object?.isObject3D) throw TypeError('Expected an Object3D to mount');
    for (let node = target; node; node = node.parent) {
      if (node === object) throw RangeError('Cannot mount an ancestor');
    }
    target.add(object);
    const release = () => {
      object.removeEventListener('removed', release);
      this.#mounts.delete(handle);
    };
    const handle = {
      dispose: () => {
        if (!this.#mounts.has(handle)) return;
        release();
        target.remove(object);
      },
    };
    object.addEventListener('removed', release);
    this.#mounts.add(handle);
    return handle;
  }
  get current() {
    return this.#animator?.clip ?? this.#loop?.current.state.clip.name;
  }

  #check(nodes) {
    const existing = playing.get(this.scene);
    if (existing && existing !== this) throw Error('Animation root already has a player');
    for (const node of nodes) checkPosition(node, this);
  }
  #claim(nodes, replace) {
    if (replace) {
      this.#check(nodes);
      this.stop();
      // External cancellation callbacks may have changed the graph's owner.
      this.#live();
    }
    this.#check(nodes);
    this.#mixer ??= new AnimationMixer(this.scene);
    playing.set(this.scene, this);
    for (const node of nodes) {
      claimPosition(node, this);
      this.#positions.add(node);
    }
  }
  #listen() {
    if (!this.#subscribe || this.#unsubscribe) return;
    const generation = ++this.#generation;
    const release = this.#subscribe((delta) => {
      if (generation === this.#generation && this.#unsubscribe) this.#advance(delta);
    });
    if (typeof release !== 'function')
      throw TypeError('Expected an animation unsubscribe function');
    if (generation !== this.#generation) release();
    else this.#unsubscribe = release;
  }
  #sampleLoop(delta) {
    const loop = this.#loop;
    this.resetReach();
    const previous = loop.active.size;
    loop.advance(delta);
    loop.apply([]);
    this.#mixer.update(delta);
    // Reconcile on switches and completed fades, including a zero-weight
    // clip interrupted by another switch before the next clock tick.
    if (!delta || previous !== loop.active.size) {
      held: for (const node of this.#positions) {
        for (const take of loop.active) if (take.state.positions.has(node)) continue held;
        releasePosition(node, this);
        this.#positions.delete(node);
      }
    }
  }
  #advance(delta) {
    if (!Number.isFinite(delta) || delta < 0)
      throw RangeError('Expected non-negative elapsed seconds');
    if (!delta) return;
    if (this.#advancing) throw Error('Recursive animation update');
    const generation = this.#generation;
    this.#advancing = true;
    try {
      if (this.#animator) this.#animator.tick(delta);
      else if (this.#loop) this.#sampleLoop(delta);
    } catch (error) {
      if (generation !== this.#generation) throw error;
      this.#fail(error);
    } finally {
      this.#advancing = false;
    }
  }
  update(delta) {
    this.#live();
    if (this.#subscribe) throw Error('Animation clock already supplied');
    this.#advance(delta);
    return this;
  }
  animator(states, options) {
    this.#live();
    const plan = animationPlan(this.animations, (name) => this.bone(name), states, options);
    const positions = new Set();
    for (const state of plan.states.values()) {
      for (const node of positionTargets(this.scene, state.tracks ?? state.clip.tracks))
        positions.add(node);
    }
    this.#claim(positions, true);
    try {
      this.#animator = startAnimator(
        this.#mixer,
        plan,
        () => this.stop(),
        () => this.resetReach(),
      );
      this.#listen();
      return this.#animator.handle;
    } catch (error) {
      this.#fail(error);
    }
  }
  play(name, { fade = 0.1 } = {}) {
    this.#live();
    if (!Number.isFinite(fade) || fade < 0) throw RangeError('Expected fade in seconds');
    const clip = findClip(this.animations, name);
    if (this.#loop?.current.state.clip === clip) return this;
    const positions = positionTargets(this.scene, clip.tracks);
    this.#claim(positions, !!this.#animator);
    try {
      this.resetReach();
      let state = this.#loops.get(clip);
      if (!state) {
        state = { clip, parts: [{ clip }], positions, speed: 1 };
        this.#loops.set(clip, state);
      }
      this.#loop ??= channel(this.#mixer);
      this.#loop.enter(state, this.#loop.current ? fade : 0);
      this.#sampleLoop(0);
      this.#listen();
    } catch (error) {
      this.#fail(error);
    }
    return this;
  }
  #fail(error) {
    disposeAll([{ dispose: () => this.stop() }], 'Animation and cleanup failed', error);
  }
  stop() {
    if (this.#stopping) return this;
    this.#stopping = true;
    this.#generation++;
    const cancel = this.#unsubscribe,
      animator = this.#animator,
      mixer = this.#mixer;
    // Discard this mixer's cache before restoring user properties. If a
    // setter throws, no later playback can reactivate its stale bindings.
    this.#unsubscribe = this.#animator = this.#loop = this.#mixer = undefined;
    this.#loops.clear();
    try {
      disposeAll(
        [
          { dispose: () => animator?.retire() },
          { dispose: () => this.resetReach() },
          { dispose: () => mixer?.stopAllAction() },
          { dispose: () => cancel?.() },
        ],
        'Animation stop failed',
      );
    } finally {
      for (const node of this.#positions) releasePosition(node, this);
      this.#positions.clear();
      if (playing.get(this.scene) === this) playing.delete(this.scene);
      this.#stopping = false;
    }
    return this;
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#subscribe = undefined;
    this.#bones.clear();
    disposeAll([{ dispose: () => this.stop() }, ...this.#mounts], 'Animation cleanup failed');
  }
}
