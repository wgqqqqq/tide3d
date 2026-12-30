import {
  BoxGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from '@tide3d/three';
import { opaqueMaterial, StaticScatter } from './scatter.js';
import { Resource, disposeAll } from './resource.js';

// Snapshot decorations only at mount time. Do not retain the original meshes
// or point a far proxy back to any of their geometry/material owners.
function proxy(parts, size) {
  const rows = new Float32Array(parts.length * 15);
  const center = new Vector3(),
    half = new Vector3();
  let at = 0;
  for (const mesh of parts) {
    const g = mesh.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const box = g.boundingBox;
    if (mesh.matrixAutoUpdate) mesh.updateMatrix();
    box.getCenter(center).applyMatrix4(mesh.matrix).toArray(rows, at);
    box.getSize(half).multiplyScalar(0.5);
    if (Math.min(half.x, half.y, half.z) <= 0)
      throw RangeError('StaticCluster proxies require three-dimensional bounds');
    const axes = mesh.matrix.elements;
    for (let axis = 0; axis < 3; axis++)
      for (let k = 0; k < 3; k++)
        rows[at + 3 + axis * 3 + k] = axes[4 * axis + k] * half.getComponent(axis);
    mesh.material.color.toArray(rows, at + 12);
    at += 15;
  }
  const host = globalThis.__tideHost?.createSimulation?.();
  let data;
  try {
    if (!host?.createProxy) throw Error('TIDE_MISSING_HLOD: rebuild the Tide3D host');
    data = host.createProxy(rows, size);
  } finally {
    host?.free?.();
  }
  const count = data.length / 19;
  if (!Number.isSafeInteger(count) || count <= 0 || count > parts.length)
    throw Error('Invalid HLOD packet');
  const result = new InstancedMesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial(), count);
  result.instanceMatrix.array.set(data.subarray(0, count * 16));
  result.instanceMatrix.needsUpdate = true;
  result.instanceColor = new InstancedBufferAttribute(data.subarray(count * 16), 3);
  result.computeBoundingSphere();
  result.receiveShadow = parts.some((o) => o.receiveShadow);
  result.castShadow = parts.some((o) => o.castShadow);
  return result;
}

function check(mesh) {
  const m = mesh?.material,
    g = mesh?.geometry;
  if (
    !mesh?.isMesh ||
    mesh.parent ||
    mesh.isInstancedMesh ||
    mesh.count !== 1 ||
    mesh.onBeforeRender !== Mesh.prototype.onBeforeRender ||
    mesh.onAfterRender !== Mesh.prototype.onAfterRender ||
    mesh.customDepthMaterial ||
    mesh.customDistanceMaterial ||
    mesh.isSkinnedMesh ||
    mesh.isBatchedMesh ||
    mesh.children.length ||
    !mesh.visible ||
    mesh.layers.mask !== 1 ||
    !g?.attributes?.position?.count ||
    g.isInstancedBufferGeometry ||
    Object.keys(g.morphAttributes).length ||
    g.drawRange.start ||
    g.drawRange.count < (g.index?.count ?? g.attributes.position.count) ||
    !(m?.isMeshStandardMaterial || m?.isMeshBasicMaterial) ||
    m.isNodeMaterial ||
    !opaqueMaterial(m) ||
    m.isMeshPhysicalMaterial ||
    Object.values(m).some((value) => value?.isTexture) ||
    m.vertexColors ||
    m.alphaTest ||
    m.wireframe ||
    m.tideProgram
  )
    throw TypeError('StaticCluster expects detached opaque solid-color meshes');
}

// Like StaticScatter, one builder per mounted cell. Only explicit own()
// transfers ownership. Templates may be shared by multiple active cells.
export class StaticCluster {
  #parent;
  #parts = new Set();
  #owned = [];
  #node;
  #scatter;
  #size;
  #stats;
  #bakeColors;
  constructor(parent, { minSize = 0, bakeColors = false } = {}) {
    this.#bakeColors = bakeColors;
    if (!parent?.isObject3D || !Number.isFinite(minSize) || minSize < 0)
      throw TypeError('Expected a cluster parent and finite non-negative minSize');
    this.#parent = parent;
    this.#size = minSize;
  }
  own(resource) {
    if (!this.#parts || typeof resource?.dispose !== 'function')
      throw TypeError('Expected a disposable resource before build');
    this.#owned.push(new Resource(resource, (value) => value.dispose()));
    return resource;
  }
  add(...meshes) {
    if (!this.#parts) throw Error('StaticCluster already built or disposed');
    for (const mesh of meshes) {
      check(mesh);
      this.#parts.add(mesh);
    }
    return this;
  }
  build(detail = 'near') {
    if (!this.#parts?.size || (detail !== 'near' && detail !== 'far'))
      throw Error('Expected a non-empty, unbuilt StaticCluster and near or far detail');
    const parts = [...this.#parts];
    let triangles = 0;
    try {
      for (const mesh of parts) {
        check(mesh);
        if (mesh === this.#parent) throw Error('Invalid cluster parent');
        triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
      }
      let drawables, output;
      if (detail === 'near') {
        this.#scatter = new StaticScatter(this.#parent, { bakeColors: this.#bakeColors });
        for (const part of parts) this.#scatter.add(part);
        this.#scatter.build();
        drawables = this.#scatter.snapshot().drawables;
        output = triangles;
      } else {
        this.#node = proxy(parts, this.#size);
        // Far cells retain neither owned input resources nor high-detail nodes.
        this.#release();
        this.#parent.add(this.#node);
        output = this.#node.count * (this.#node.geometry.index.count / 3);
        drawables = 1;
      }
      this.#stats = Object.freeze({
        detail,
        parts: parts.length,
        triangles: output,
        sourceTriangles: triangles,
        drawables,
      });
      this.#parts = null;
      return this;
    } catch (error) {
      disposeAll([this], 'StaticCluster build and release failed', error);
    }
  }
  snapshot() {
    if (!this.#stats) throw Error('No live StaticCluster');
    return this.#stats;
  }
  #release() {
    const owned = this.#owned;
    this.#owned = [];
    disposeAll(owned, 'StaticCluster input release failed');
  }
  dispose() {
    this.#parts = this.#stats = this.#parent = null;
    const owned = this.#owned;
    this.#owned = [];
    if (this.#scatter) {
      owned.unshift(this.#scatter);
      this.#scatter = null;
    }
    if (this.#node) {
      const node = this.#node;
      this.#node = null;
      owned.unshift(
        {
          dispose: () => {
            node.removeFromParent();
          },
        },
        node,
        node.geometry,
        node.material,
      );
    }
    disposeAll(owned, 'StaticCluster release failed');
  }
}
