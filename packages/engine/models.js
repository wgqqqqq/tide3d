import { AnimationMixer } from '@tide3d/three';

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
    const subscribe = () => this.#game.onTick(({ delta }) => mixer.update(delta));
    let action,
      disposed = false,
      unsubscribe;
    return {
      scene,
      animations,
      get current() {
        return action?.getClip().name;
      },
      play(name, { fade = 0.1 } = {}) {
        if (disposed) throw new Error('Model disposed');
        if (!Number.isFinite(fade) || fade < 0) throw new RangeError('Expected fade in seconds');
        const clip = animations.find((clip) => clip.name === name);
        if (!clip) throw new RangeError('Unknown animation ' + name);
        if (clip === action?.getClip()) return this;
        const previous = action;
        action = mixer.clipAction(clip).reset().play();
        if (previous) {
          if (fade) action.crossFadeFrom(previous, fade, false);
          else previous.stop();
        }
        mixer.update(0);
        unsubscribe ??= subscribe();
        return this;
      },
      stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        mixer.stopAllAction();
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
