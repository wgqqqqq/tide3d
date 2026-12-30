import {
  Color,
  InstancedBufferAttribute,
  MeshBasicMaterial,
  MeshStandardMaterial,
  InstancedMesh,
  Material,
  Mesh,
  NormalBlending,
} from '@tide3d/three';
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

function createBatch(first, material, count) {
  const batch = new InstancedMesh(first.geometry, material, count);
  batch.layers.mask = first.layers.mask;
  batch.castShadow = first.castShadow;
  batch.receiveShadow = first.receiveShadow;
  batch.frustumCulled = first.frustumCulled;
  batch.renderOrder = first.renderOrder;
  return batch;
}

function instance(parts) {
  const batch = createBatch(parts[0], parts[0].material, parts.length);
  parts.forEach((part, i) => batch.setMatrixAt(i, part.matrix));
  batch.instanceMatrix.needsUpdate = true;
  batch.computeBoundingSphere();
  return batch;
}

// Bake only immutable, opaque, untextured solids. Include every scalar render
// state (including properties omitted from three's JSON). Non-black emission,
// HDR and exact linear tints stay on their original material path.
function solid(m) {
  const proto = Object.getPrototypeOf(m);
  if (
    (proto !== MeshStandardMaterial.prototype && proto !== MeshBasicMaterial.prototype) ||
    m.vertexColors ||
    m.wireframe ||
    m.alphaTest ||
    m.clippingPlanes ||
    m.tideProgram ||
    m.customProgramCacheKey !== Material.prototype.customProgramCacheKey ||
    (m.emissive && !m.emissive.equals(new Color(0))) ||
    !m.color.equals(new Color(m.color.getHex())) ||
    Object.keys(m.userData).length
  )
    return null;
  const state = { type: m.type };
  for (const key of Object.keys(m)) {
    if (key === 'uuid' || key === 'name' || key === 'version' || key === 'color') continue;
    const value = m[key];
    if (value?.isTexture || typeof value === 'function') return null;
    if (value !== null && typeof value !== 'object') state[key] = value;
  }
  return JSON.stringify(state);
}

function compile(rows, meshes, styles, batches, singles, paints) {
  const host = globalThis.__tideHost?.createSimulation?.();
  if (!host) throw Error('StaticScatter bakeColors requires a Tide3D host');
  const palette = new Map();
  let runs;
  try {
    runs = host.compileScatter(rows);
  } finally {
    host?.free?.();
  }
  for (let i = 0; i < runs.length; ) {
    const first = meshes[runs[i++]],
      count = runs[i++];
    if (count === 1) {
      singles.add(first);
      continue;
    }
    const style = styles.get(first.material);
    let material = palette.get(style);
    if (!material) {
      material = first.material.clone();
      palette.set(style, material);
      paints.push(material);
      material.color.setRGB(1, 1, 1);
    }
    const batch = createBatch(first, material, count);
    batches.push(batch);
    batch.instanceMatrix.array.set(runs.subarray(i, i + 16 * count));
    i += 16 * count;
    batch.instanceColor = new InstancedBufferAttribute(runs.slice(i, i + 3 * count), 3);
    i += 3 * count;
    batch.computeBoundingSphere();
  }
}

export class StaticScatter {
  #bakeColors;
  #paints = [];
  #root;
  #cellSize;
  #pending = new Set();
  #batches = [];
  #singles = [];
  #cells = 0;
  #instances = 0;

  constructor(root, { cellSize = 16, bakeColors = false } = {}) {
    if (!root?.isObject3D) throw TypeError('Expected a scatter parent');
    if (!Number.isFinite(cellSize) || cellSize <= 0)
      throw RangeError('Expected a positive cell size');
    this.#root = root;
    this.#cellSize = cellSize;
    this.#bakeColors = bakeColors;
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
    const rows = this.#bakeColors ? new Float64Array(this.#pending.size * 14) : null;
    const solids = [],
      styles = new Map(),
      keys = new Map();
    for (const mesh of this.#pending) {
      this.#check(mesh);
      if (!eligible(mesh)) {
        singles.add(mesh);
        continue;
      }
      const { x, z } = mesh.position;
      const cell = Math.round(x / this.#cellSize) + ',' + Math.round(z / this.#cellSize);
      cells.add(cell);
      const flags = [
        cell,
        mesh.geometry.id,
        mesh.layers.mask,
        mesh.castShadow,
        mesh.receiveShadow,
        mesh.frustumCulled,
        mesh.renderOrder,
      ].join(':');
      const m = mesh.material;
      if (rows && !mesh.pivot) {
        if (!styles.has(m)) styles.set(m, solid(m));
        const style = styles.get(m);
        if (style !== null) {
          const group = flags + ':' + style;
          if (!keys.has(group)) keys.set(group, keys.size);
          const i = solids.length * 14;
          rows[i] = keys.get(group);
          mesh.position.toArray(rows, i + 1);
          mesh.quaternion.toArray(rows, i + 4);
          mesh.scale.toArray(rows, i + 8);
          m.color.toArray(rows, i + 11);
          solids.push(mesh);
          continue;
        }
      }
      mesh.updateMatrix();
      if (!mesh.matrix.elements.every(Number.isFinite))
        throw RangeError('Invalid scatter transform');
      const key = flags + ':' + m.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(mesh);
    }
    if (solids.length)
      compile(
        rows.subarray(0, solids.length * 14),
        solids,
        styles,
        this.#batches,
        singles,
        this.#paints,
      );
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
    release.push(...this.#paints);
    this.#paints.length = 0;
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
