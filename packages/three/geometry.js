// Keep the same BufferGeometry class for loaders, helpers and application code.
// A native host can borrow dense typed arrays for a complete operation. Other
// layouts retain three.core's accessor, morph-target and diagnostic behavior.
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Sphere,
  Float32BufferAttribute,
  Uint16BufferAttribute,
  Uint32BufferAttribute,
} from './three.core.js';

const stats = {
  normals: 0,
  boxes: 0,
  spheres: 0,
  vertices: 0,
  milliseconds: 0,
  generated: 0,
  generatedVertices: 0,
  generationMilliseconds: 0,
};
let installed = false;

export function geometryStats() {
  return { ...stats };
}

function packed(a, size) {
  const base = BufferAttribute.prototype;
  return (
    a instanceof BufferAttribute &&
    !a.normalized &&
    a.itemSize === size &&
    a.count * size === a.array?.length &&
    a.getX === base.getX &&
    (size === 1 || (a.getY === base.getY && a.getZ === base.getZ))
  );
}

function positions(a) {
  return packed(a, 3) && a.count >= 128 && a.array instanceof Float32Array;
}

// The concrete three.js typed-attribute constructors copy typed arrays.
// Start empty and adopt the Rust allocation while preserving class identity.
function attribute(Type, array, size) {
  const out = new Type([], size);
  out.array = array;
  out.count = array.length / size;
  return out;
}

function installConstructors(host, now) {
  Object.defineProperty(BufferGeometry.prototype, Symbol.for('tide3d.generateGeometry'), {
    configurable: true,
    value() {
      const p = this.parameters;
      for (const k of Object.keys(p)) {
        if (k === 'openEnded' ? typeof p[k] !== 'boolean' : !Number.isFinite(p[k])) return false;
      }
      const start = now();
      const data = host.generateGeometry(this.type, p);
      if (!data) return false;
      const { groups, index, position, normal, uv } = data;
      for (let i = 0; i < groups.length; i += 3)
        this.addGroup(groups[i], groups[i + 1], groups[i + 2]);
      this.setIndex(
        attribute(
          index instanceof Uint16Array ? Uint16BufferAttribute : Uint32BufferAttribute,
          index,
          1,
        ),
      );
      this.setAttribute('position', attribute(Float32BufferAttribute, position, 3));
      this.setAttribute('normal', attribute(Float32BufferAttribute, normal, 3));
      this.setAttribute('uv', attribute(Float32BufferAttribute, uv, 2));
      stats.generated++;
      stats.generatedVertices += position.length / 3;
      stats.generationMilliseconds += now() - start;
      return true;
    },
  });
}

export function installNativeGeometry() {
  const host = globalThis.__native;
  if (installed || !host?.geometryNormals || !host.geometryBounds) return;
  installed = true;
  const proto = BufferGeometry.prototype;
  const { computeVertexNormals, normalizeNormals } = proto;
  const now = host.clock || Date.now;
  if (host.generateGeometry) installConstructors(host, now);

  function record(name, count, start) {
    stats[name]++;
    stats.vertices += count;
    stats.milliseconds += now() - start;
  }

  proto.computeVertexNormals = function () {
    const p = this.getAttribute('position');
    const n = this.getAttribute('normal');
    const i = this.index;
    if (
      !positions(p) ||
      this.normalizeNormals !== normalizeNormals ||
      (i &&
        !(packed(i, 1) && (i.array instanceof Uint16Array || i.array instanceof Uint32Array))) ||
      (n &&
        n.count === p.count &&
        (!positions(n) ||
          n.setXYZ !== BufferAttribute.prototype.setXYZ ||
          n.array.buffer === p.array.buffer ||
          n.array.buffer === i?.array.buffer))
    ) {
      return computeVertexNormals.call(this);
    }
    const start = now();
    const data = host.geometryNormals(p.array, i?.array ?? null);
    if (!data) return computeVertexNormals.call(this);
    let out = n;
    if (!out || out.count !== p.count) {
      out = new BufferAttribute(data, 3);
      this.setAttribute('normal', out);
    } else {
      out.array.set(data);
    }
    out.needsUpdate = true;
    record('normals', p.count, start);
  };

  for (const sphere of [false, true]) {
    const key = sphere ? 'computeBoundingSphere' : 'computeBoundingBox';
    const original = proto[key];
    proto[key] = function () {
      const p = this.getAttribute('position');
      if (!positions(p) || this.morphAttributes.position?.length) return original.call(this);
      const start = now();
      const data = host.geometryBounds(p.array, sphere);
      if (!data) return original.call(this);
      const [x, y, z, u, v, w, radius] = data;
      if (sphere) {
        const out = (this.boundingSphere ??= new Sphere());
        out.center.set((x + u) * 0.5, (y + v) * 0.5, (z + w) * 0.5);
        out.radius = radius;
      } else {
        const out = (this.boundingBox ??= new Box3());
        out.min.set(x, y, z);
        out.max.set(u, v, w);
      }
      record(sphere ? 'spheres' : 'boxes', p.count, start);
    };
  }
}
