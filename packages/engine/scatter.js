import { InstancedMesh, Material, Mesh, NormalBlending } from '@tide3d/three';
import { disposeAll } from './resource.js';

// Opt in only disposable, static decorations. Preserve objects with their own
// render hooks, identity, hierarchy, deformations or order-dependent shading.
function eligible(mesh) {
  const { geometry: g, material: m, scale } = mesh;
  return (
    Object.getPrototypeOf(mesh) === Mesh.prototype &&
    mesh.count === 1 &&
    mesh.visible &&
    !mesh.name &&
    !mesh.children.length &&
    !mesh.animations.length &&
    !mesh._listeners &&
    !Object.keys(mesh.userData).length &&
    mesh.matrixAutoUpdate &&
    mesh.matrixWorldAutoUpdate &&
    mesh.updateMatrix === Mesh.prototype.updateMatrix &&
    mesh.updateMatrixWorld === Mesh.prototype.updateMatrixWorld &&
    mesh.raycast === Mesh.prototype.raycast &&
    mesh.onBeforeRender === Mesh.prototype.onBeforeRender &&
    mesh.onAfterRender === Mesh.prototype.onAfterRender &&
    mesh.onBeforeShadow === Mesh.prototype.onBeforeShadow &&
    mesh.onAfterShadow === Mesh.prototype.onAfterShadow &&
    !mesh.customDepthMaterial &&
    !mesh.customDistanceMaterial &&
    scale.x > 0 &&
    scale.y > 0 &&
    scale.z > 0 &&
    g?.attributes?.position &&
    !g.isInstancedBufferGeometry &&
    !Object.keys(g.morphAttributes).length &&
    opaqueMaterial(m)
  );
}

export function opaqueMaterial(m) {
  return (
    (m?.isMeshBasicMaterial ||
      m?.isMeshStandardMaterial ||
      m?.isMeshLambertMaterial ||
      m?.isMeshPhongMaterial) &&
    m.visible &&
    !m.transparent &&
    !m.transmission &&
    m.opacity === 1 &&
    m.blending === NormalBlending &&
    m.depthTest &&
    m.depthWrite &&
    !m.stencilWrite &&
    m.onBeforeRender === Material.prototype.onBeforeRender &&
    m.onBeforeCompile === Material.prototype.onBeforeCompile
  );
}

function instance(parts) {
  const first = parts[0];
  const batch = new InstancedMesh(first.geometry, first.material, parts.length);
  batch.layers.mask = first.layers.mask;
  batch.castShadow = first.castShadow;
  batch.receiveShadow = first.receiveShadow;
  batch.frustumCulled = first.frustumCulled;
  batch.renderOrder = first.renderOrder;
  parts.forEach((part, i) => batch.setMatrixAt(i, part.matrix));
  batch.instanceMatrix.needsUpdate = true;
  batch.computeBoundingSphere();
  return batch;
}

export class StaticScatter {
  #root;
  #cellSize;
  #pending = new Set();
  #batches = [];
  #singles = [];
  #cells = 0;
  #instances = 0;

  constructor(root, { cellSize = 16 } = {}) {
    if (!root?.isObject3D) throw TypeError('Expected a scatter parent');
    if (!Number.isFinite(cellSize) || cellSize <= 0)
      throw RangeError('Expected a positive cell size');
    this.#root = root;
    this.#cellSize = cellSize;
  }

  #check(mesh) {
    if (!mesh?.isMesh || mesh.parent) throw TypeError('Expected an unattached decoration mesh');
    for (let parent = this.#root; parent; parent = parent.parent)
      if (parent === mesh) throw TypeError('Cannot add an ancestor to StaticScatter');
  }

  add(...meshes) {
    if (!this.#pending) throw Error('StaticScatter already built or disposed');
    for (const mesh of meshes) this.#check(mesh);
    for (const mesh of meshes) this.#pending.add(mesh);
    return this;
  }

  build() {
    if (!this.#pending) throw Error('StaticScatter already built or disposed');
    const groups = new Map(),
      cells = new Set();
    // Keep fallback objects in authoring order, including the singleton cells.
    const singles = new Set();
    for (const mesh of this.#pending) {
      this.#check(mesh);
      if (!eligible(mesh)) {
        singles.add(mesh);
        continue;
      }
      mesh.updateMatrix();
      if (!mesh.matrix.elements.every(Number.isFinite))
        throw RangeError('Invalid scatter transform');
      const { x, z } = mesh.position;
      const cell = Math.round(x / this.#cellSize) + ',' + Math.round(z / this.#cellSize);
      cells.add(cell);
      const key = [
        cell,
        mesh.geometry.id,
        mesh.material.id,
        mesh.layers.mask,
        mesh.castShadow,
        mesh.receiveShadow,
        mesh.frustumCulled,
        mesh.renderOrder,
      ].join(':');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(mesh);
    }
    for (const parts of groups.values()) {
      if (parts.length === 1) singles.add(parts[0]);
      else this.#batches.push(instance(parts));
    }
    this.#cells = cells.size;
    this.#instances = this.#pending.size - singles.size;
    this.#singles = [...this.#pending].filter((mesh) => singles.has(mesh));
    this.#pending = null;
    for (const node of this.#batches) this.#root.add(node);
    for (const node of this.#singles) this.#root.add(node);
    return this;
  }

  snapshot() {
    const singles = this.#singles.length,
      batches = this.#batches.length;
    return {
      objects: this.#instances + singles,
      cells: this.#cells,
      batches,
      instances: this.#instances,
      singles,
      drawables: batches + singles,
    };
  }

  dispose() {
    this.#pending = null;
    const release = [];
    for (const batch of this.#batches) {
      release.push({ dispose: () => batch.removeFromParent() }, batch);
    }
    const root = this.#root;
    for (const mesh of this.#singles) {
      release.push({
        dispose() {
          if (mesh.parent === root) mesh.removeFromParent();
        },
      });
    }
    this.#batches.length = this.#singles.length = 0;
    this.#cells = this.#instances = 0;
    this.#root = null;
    disposeAll(release, 'StaticScatter release failed');
  }
}
