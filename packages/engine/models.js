import { parseGLB } from './decode.js';
import { AnimationPlayer } from './animation.js';
import { Resource, disposeAll } from './resource.js';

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

// A single lifetime does not imply a single identity. Each member must
// reject competing claims (e.g. level.own(mesh.geometry)) while any
// reference to the shared model is live.
function ownGroup(resources) {
  return new Resource(
    resources,
    (items) => disposeAll(items, 'Model resource cleanup failed'),
    resources,
  );
}

export class Models {
  #subscribe;
  #owned = new Set();
  dispose() {
    if (!this.#owned) return;
    const owned = this.#owned;
    this.#owned = this.#subscribe = undefined;
    disposeAll(owned, 'Model library cleanup failed');
  }
  constructor(subscribe) {
    if (subscribe !== undefined && typeof subscribe !== 'function')
      throw TypeError('Expected a sample subscription function');
    this.#subscribe = subscribe;
  }

  async load(source) {
    if (!this.#owned) throw Error('Models disposed');
    if (!(source instanceof ArrayBuffer || source instanceof Uint8Array)) {
      throw new TypeError('Expected GLB bytes');
    }
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
    if (
      bytes.length < 12 ||
      new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) !== 0x46546c67
    )
      throw new TypeError('Expected a GLB file');
    const buffer =
      bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer;
    const { scene, animations } = await parseGLB(buffer);
    const owner = ownGroup(importedResources(scene));
    try {
      // Account for all resources, including skeletons, even when the
      // requesting game was destroyed while the decoder was running.
      const model = new Model(scene, animations, owner, this.#subscribe, this.#owned);
      if (!this.#owned) {
        model.dispose();
        throw Error('Models disposed during load');
      }
      return model;
    } catch (error) {
      disposeAll([owner], 'Model creation and cleanup failed', error);
    }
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

// Only a loaded model owns its imported resources. Standalone players borrow
// the graph and never dispose or detach it.
class Model extends AnimationPlayer {
  #imported = new WeakSet();
  #skeletons;
  #owner;
  #lease;
  #subscribe;

  #library;
  constructor(scene, animations, owner, subscribe, library) {
    super(scene, animations, subscribe);
    this.#subscribe = subscribe;
    this.#owner = owner;
    const skeletons = new Set();
    scene.traverse((node) => {
      this.#imported.add(node);
      if (node.skeleton) skeletons.add(node.skeleton);
    });
    this.#skeletons = ownGroup(skeletons);
    this.#lease = owner.acquire(() => owner.dispose());
    this.#library = library;
    library?.add(this);
  }
  clone() {
    if (!this.#owner) throw Error('Model disposed');
    const scene = duplicateRig(this.scene, this.#imported);
    return new Model(scene, this.animations, this.#owner, this.#subscribe, this.#library);
  }
  dispose() {
    if (!this.#owner) return;
    this.#library?.delete(this);
    this.#library = undefined;
    const parts = [
      { dispose: () => super.dispose() },
      { dispose: () => this.scene.removeFromParent() },
      this.#skeletons,
      this.#lease,
    ];
    this.#owner = this.#subscribe = this.#lease = undefined;
    this.#skeletons = undefined;
    disposeAll(parts, 'Model cleanup failed');
  }
}
