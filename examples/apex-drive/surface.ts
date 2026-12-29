import * as T from '@tide3d/three';

export type XYZ = [number, number, number];
export const tau = 2 * Math.PI;
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export function finish(color: number, metalness: number, roughness: number) {
  return new T.MeshStandardMaterial({ color, metalness, roughness, side: T.DoubleSide });
}
export function lamp(color: number, intensity: number) {
  return new T.MeshStandardMaterial({
    color: 0,
    emissive: color,
    emissiveIntensity: intensity,
    side: T.DoubleSide,
  });
}

// Deterministic tileable height field, converted to a tangent normal map and
// an independent G-channel roughness map. The alpha channel remains opaque.
export function grain(size: number, amount: number, weave = false) {
  const normals = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const h = new Float32Array(size * size);
  let seed = 2461;
  for (let i = 0; i < h.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const u = i % size,
      v = Math.floor(i / size);
    h[i] = weave
      ? 0.5 +
        0.33 * Math.sin((tau * (u + v)) / 12) * Math.cos((tau * (u - v)) / 8) +
        0.1 * Math.sin((tau * u) / 3)
      : seed / 4294967296;
  }
  for (let i = 0; i < h.length; i++) {
    const x = i % size,
      y = Math.floor(i / size);
    const dx = h[i] - h[((x + 1) % size) + y * size];
    const dy = h[i] - h[((y + 1) % size) * size + x];
    normals.set([128 + 116 * dx, 128 + 116 * dy, 255, 255], 4 * i);
    rough.set([255, 193 + 62 * h[i], 255, 255], 4 * i);
  }
  function texture(data: Uint8Array) {
    const tex = new T.DataTexture(data, size, size);
    tex.magFilter = tex.minFilter = T.LinearFilter;
    tex.wrapS = tex.wrapT = T.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }
  return {
    normalMap: texture(normals),
    normalScale: new T.Vector2(amount, amount),
    roughnessMap: texture(rough),
  };
}

// Panel strips, swept skins and revolved parts each use the same UV lattice.
export function patch(n: number, m: number, f: (u: number, v: number) => XYZ, flip = false) {
  const positions: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  for (let j = 0; j <= m; j++)
    for (let i = 0; i <= n; i++) {
      positions.push(...f(i / n, j / m));
      uv.push(i / n, j / m);
      if (i < n && j < m) {
        const a = j * (n + 1) + i,
          b = a + 1,
          c = a + n + 1,
          d = c + 1;
        if (flip) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

// Coalesce rigid panels by finish once at authoring time. The wheels and
// steerable carriers keep independent Object3D transforms.
export class Panels {
  private sheets = new Map<T.Material, T.BufferGeometry[]>();
  add(m: T.Material, g: T.BufferGeometry) {
    const list = this.sheets.get(m) ?? [];
    list.push(g);
    this.sheets.set(m, list);
  }
  box(m: T.Material, pos: XYZ, size: XYZ, rot: XYZ = [0, 0, 0]) {
    const g = new T.BoxGeometry(...size);
    g.rotateX(rot[0])
      .rotateY(rot[1])
      .rotateZ(rot[2])
      .translate(...pos);
    this.add(m, g);
  }
  line(m: T.Material, pts: XYZ[], radius: number, closed = false) {
    const path = new T.CatmullRomCurve3(
      pts.map((p) => new T.Vector3(...p)),
      closed,
    );
    this.add(m, new T.TubeGeometry(path, Math.max(4, pts.length * 2), radius, 6, closed));
  }
  group(shadows = true) {
    const out = new T.Group();
    for (const [mat, parts] of this.sheets) {
      const g = new T.BufferGeometry();
      const indices: number[] = [];
      let count = 0;
      for (const p of parts) {
        const ids = p.index!;
        for (let i = 0; i < ids.count; i++) indices.push(count + ids.getX(i));
        count += p.attributes.position.count;
      }
      for (const key of ['position', 'normal', 'uv']) {
        const width = key === 'uv' ? 2 : 3;
        const b = new Float32Array(count * width);
        let pos = 0;
        for (const p of parts) {
          const a = p.attributes[key].array;
          b.set(a, pos);
          pos += a.length;
        }
        g.setAttribute(key, new T.BufferAttribute(b, width));
      }
      g.setIndex(indices);
      const mesh = new T.Mesh(g, mat);
      mesh.castShadow = shadows;
      mesh.receiveShadow = true;
      out.add(mesh);
    }
    this.sheets.clear();
    return out;
  }
}
