import * as T from '@tide3d/three';

// One instanced draw per distinct geometry. A shared palette index is not
// required, so adjoining districts can use different colors and seeds.
export class District {
  #seed;
  #batches = new Map();
  #group;
  #night = false;

  constructor(seed = 1) {
    if (!Number.isSafeInteger(seed)) throw TypeError('Expected an integer district seed');
    this.#seed = seed >>> 0;
  }
  random() {
    this.#seed = (Math.imul(1664525, this.#seed) + 1013904223) >>> 0;
    return this.#seed / 4294967296;
  }
  blocks({ columns, rows, size, street }, visit) {
    if (
      !Number.isSafeInteger(columns) ||
      columns <= 0 ||
      !Number.isSafeInteger(rows) ||
      rows <= 0 ||
      !Number.isFinite(size) ||
      !Number.isFinite(street) ||
      street < 0 ||
      size <= street
    )
      throw RangeError('Expected a positive grid with streets narrower than its blocks');
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++)
        visit(
          (column + 0.5 - columns / 2) * size,
          (row + 0.5 - rows / 2) * size,
          size - street,
          column,
          row,
        );
  }
  stamp(geometry, transform, color, night = color) {
    if (this.#group) throw Error('District is already built');
    let b = this.#batches.get(geometry);
    if (!b) {
      b = { matrices: [], day: [], night: [] };
      this.#batches.set(geometry, b);
    }
    transform.toArray(b.matrices, b.matrices.length);
    b.day.push(color);
    b.night.push(night);
  }
  build(parent) {
    if (this.#group) throw Error('District is already built');
    const group = new T.Group();
    for (const [geometry, b] of this.#batches) {
      b.mesh = new T.InstancedMesh(
        geometry,
        new T.MeshBasicMaterial({
          vertexColors: !!geometry.attributes.color,
        }),
        b.day.length,
      );
      b.mesh.instanceMatrix.array.set(b.matrices);
      b.mesh.instanceMatrix.needsUpdate = true;
      b.matrices = [];
      group.add(b.mesh);
    }
    this.#group = group;
    this.#paint();
    parent.add(group);
    return group;
  }
  #paint() {
    const color = new T.Color();
    for (const b of this.#batches.values()) {
      const palette = this.#night ? b.night : b.day;
      for (let i = 0; i < palette.length; i++) b.mesh.setColorAt(i, color.setHex(palette[i]));
      b.mesh.instanceColor.needsUpdate = true;
    }
  }
  night(value) {
    if (this.#night === value) return;
    this.#night = value;
    if (this.#group) this.#paint();
  }
  dispose() {
    this.#group?.removeFromParent();
    for (const b of this.#batches.values()) {
      b.mesh?.dispose();
      b.mesh?.material.dispose();
    }
    this.#batches.clear();
    this.#group = undefined;
  }
}
