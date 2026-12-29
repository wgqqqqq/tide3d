import {
  AnimationClip,
  AnimationMixer,
  LoopOnce,
  LoopRepeat,
  PropertyBinding,
  Quaternion,
  Vector3,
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
  function tick({ delta }) {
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

function modelInstance(scene, animations, owner, subscribe) {
  owner.instances++;
  const mixer = new AnimationMixer(scene);
  const corrections = new Map();
  function resetReach() {
    for (const [joint, original] of corrections) joint.quaternion.copy(original);
    corrections.clear();
  }
  function samplePose(delta) {
    resetReach();
    mixer.update(delta);
  }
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
    reach(name, target, options) {
      return solveReach(bone(name), target, options, corrections);
    },
    resetReach,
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
      animator = startAnimator(mixer, plan, () => this.stop(), resetReach);
      unsubscribe = subscribe(animator.tick);
      return animator.handle;
    },
    play(name, { fade = 0.1 } = {}) {
      if (disposed) throw new Error('Model disposed');
      if (!Number.isFinite(fade) || fade < 0) throw new RangeError('Expected fade in seconds');
      const clip = findClip(animations, name);
      if (animator) this.stop();
      if (clip === action?.getClip()) return this;
      resetReach();
      const previous = action;
      action = mixer.clipAction(clip).reset().play();
      if (previous) {
        if (fade) action.crossFadeFrom(previous, fade, false);
        else previous.stop();
      }
      mixer.update(0);
      unsubscribe ??= subscribe(({ delta }) => samplePose(delta));
      return this;
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      resetReach();
      if (animator) animator.retire();
      mixer.stopAllAction();
      if (animator) {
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
