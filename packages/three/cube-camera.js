// Small, depth-tested CPU reflection captures. The live cube has the same
// face order as the renderer. A stable revision skips Rust probe filtering.
import {
  CubeCamera as CoreCamera,
  CubeTexture,
  WebGLRenderTarget,
  Color,
  Matrix4,
  Vector2,
  Vector3,
  RGBAFormat,
  UnsignedByteType,
  SRGBColorSpace,
  WebGLCoordinateSystem,
} from './three.core.js';
import { pixels } from './scene-images.js';

export class WebGLCubeRenderTarget extends WebGLRenderTarget {
  constructor(size = 1, options = {}) {
    super(size, size, options);
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      this.texture.type !== UnsignedByteType ||
      this.texture.format !== RGBAFormat ||
      this.textures.length !== 1 ||
      this.depthTexture ||
      options.colorSpace
    )
      throw Error('Dynamic probe capture requires a single linear RGBA8 cube');
    this.isWebGLCubeRenderTarget = true;
    this.texture = new CubeTexture();
    this.texture.isRenderTargetTexture = true;
    this.texture.isDynamicProbeTexture = true;
    this.texture.renderTarget = this;
  }
  dispose() {
    this.texture.dispose();
    super.dispose();
  }
}

const sources = new WeakMap();
function imageFor(map) {
  if (!map || map.isRenderTargetTexture || map.type !== UnsignedByteType || map.isCubeTexture)
    return;
  const old = sources.get(map);
  if (old?.version === map.source.version && old.image === map.image) return old;
  const [width, height, data] = pixels(map);
  if (!width || !height) return;
  const sample = { version: map.source.version, image: map.image, width, height, data };
  sources.set(map, sample);
  return sample;
}

function facePosition(point, face, output) {
  const { x, y, z } = point;
  let u, v, t;
  switch (face) {
    case 0:
      t = x;
      u = -z;
      v = -y;
      break;
    case 1:
      t = -x;
      u = z;
      v = -y;
      break;
    case 2:
      t = y;
      u = x;
      v = z;
      break;
    case 3:
      t = -y;
      u = x;
      v = -z;
      break;
    case 4:
      t = z;
      u = x;
      v = -y;
      break;
    default:
      t = -z;
      u = -x;
      v = -y;
  }
  output.u = point.u;
  output.v = point.v;
  return output.set(u, v, t);
}

function project(p, side) {
  const w = 1 / p.z;
  p.u *= w;
  p.v *= w;
  p.set((p.x * w + 1) * side * 0.5 - 0.5, (p.y * w + 1) * side * 0.5 - 0.5, w);
}

function triangle(face, side, a, b, c, paint, near, far) {
  if (a.z < near && b.z < near && c.z < near) return;
  // Clip large triangles (walls and floors in particular) before projection.
  if (a.z < near || b.z < near || c.z < near) {
    const poly = [];
    let prev = c;
    for (const p of [a, b, c]) {
      if (p.z < near !== prev.z < near) {
        const t = (near - prev.z) / (p.z - prev.z);
        const cross = new Vector3().lerpVectors(prev, p, t);
        cross.u = prev.u + t * (p.u - prev.u);
        cross.v = prev.v + t * (p.v - prev.v);
        poly.push(cross);
      }
      if (p.z >= near) poly.push(p);
      prev = p;
    }
    for (const p of poly) project(p, side);
    for (let k = 2; k < poly.length; k++)
      drawFace(face, side, poly[0], poly[k - 1], poly[k], paint, far);
  } else {
    project(a, side);
    project(b, side);
    project(c, side);
    drawFace(face, side, a, b, c, paint, far);
  }
}

function drawFace(face, side, a, b, c, paint, far) {
  const minX = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
  const minY = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
  const maxX = Math.min(side - 1, Math.floor(Math.max(a.x, b.x, c.x)));
  const maxY = Math.min(side - 1, Math.floor(Math.max(a.y, b.y, c.y)));
  if (minX > maxX || minY > maxY) return;
  const bx = b.x - a.x,
    by = b.y - a.y,
    cx = c.x - a.x,
    cy = c.y - a.y;
  const area = bx * cy - by * cx;
  if (!area) return;
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const u = ((x - a.x) * cy - (y - a.y) * cx) / area;
      const v = ((y - a.y) * bx - (x - a.x) * by) / area;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const z = 1 / (a.z + (b.z - a.z) * u + (c.z - a.z) * v);
      const i = y * side + x;
      if (z > far || z >= face.depth[i]) continue;
      const { map, srgb, base, ink, texel, emission, material, coord, fog } = paint;
      ink.copy(base);
      if (map) {
        const s = z * (a.u + (b.u - a.u) * u + (c.u - a.u) * v);
        const t = z * (a.v + (b.v - a.v) * u + (c.v - a.v) * v);
        material.map.transformUv(coord.set(s, t));
        const col = Math.min(map.width - 1, Math.floor(coord.x * map.width));
        const row = Math.min(map.height - 1, Math.floor(coord.y * map.height));
        const p = 4 * (row * map.width + col);
        if (
          material.alphaTest > 0 &&
          (material.opacity * map.data[p + 3]) / 255 < material.alphaTest
        )
          continue;
        texel.setRGB(map.data[p] / 255, map.data[p + 1] / 255, map.data[p + 2] / 255);
        if (srgb) texel.convertSRGBToLinear();
        ink.multiply(texel);
      }
      face.depth[i] = z;
      ink.add(emission);
      if (fog?.isFogExp2) ink.lerp(fog.color, 1 - Math.exp(-((z * fog.density) ** 2)));
      ink.multiplyScalar(255);
      face.data[i * 4] = ink.r;
      face.data[i * 4 + 1] = ink.g;
      face.data[i * 4 + 2] = ink.b;
    }
}

function capture(mesh, material, transform, faces, near, far, light, fog) {
  const { attributes, index, drawRange } = mesh.geometry;
  const n = attributes.position?.count;
  if (!n) return;
  const side = faces[0].width;
  const end = Math.min(index?.count ?? n, drawRange.start + drawRange.count);
  const vertices = [],
    a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  const vertex = (i) => {
    if (!vertices[i]) {
      const v = mesh.getVertexPosition(i, new Vector3()).applyMatrix4(transform);
      v.u = map ? uv.getX(i) : 0;
      v.v = map ? uv.getY(i) : 0;
      vertices[i] = v;
    }
    return vertices[i];
  };
  const base = material.color.clone();
  if (!material.isMeshBasicMaterial) base.multiply(light);
  const ink = new Color(),
    texel = new Color();
  const uv = attributes.uv;
  const map = uv && imageFor(material.map);
  const emission =
    material.emissive?.clone().multiplyScalar(material.emissiveIntensity) ?? new Color(0);
  if (map && material.map.matrixAutoUpdate) material.map.updateMatrix();
  const paint = {
    map,
    base,
    ink,
    texel,
    emission,
    material,
    coord: new Vector2(),
    fog: material.fog ? fog : null,
    srgb: material.map?.colorSpace === SRGBColorSpace,
  };
  for (let i = drawRange.start; i + 2 < end; i += 3) {
    const j = index ? index.getX(i) : i,
      k = index ? index.getX(i + 1) : i + 1,
      l = index ? index.getX(i + 2) : i + 2;
    const A = vertex(j),
      B = vertex(k),
      C = vertex(l);
    for (let f = 0; f < 6; f++) {
      facePosition(A, f, a);
      facePosition(B, f, b);
      facePosition(C, f, c);
      triangle(faces[f], side, a, b, c, paint, near, far);
    }
  }
}

export class CubeCamera extends CoreCamera {
  update(renderer, scene) {
    const target = this.renderTarget;
    if (
      !target?.texture?.isDynamicProbeTexture ||
      this.activeMipmapLevel !== 0 ||
      target.width !== target.height
    )
      throw Error('Expected a square WebGLCubeRenderTarget at level zero');
    if (this.coordinateSystem !== WebGLCoordinateSystem) {
      this.coordinateSystem = WebGLCoordinateSystem;
      this.updateCoordinateSystem();
    }
    scene.updateMatrixWorld();
    this.updateWorldMatrix(true, false);
    const view = new Matrix4().copy(this.matrixWorld).invert();
    const { near, far } = this.children[0];
    if (!(near > 0 && far > near) || !Number.isSafeInteger(target.width) || target.width < 1)
      throw RangeError('Invalid probe dimensions or camera range');
    const side = Math.min(32, target.width);
    const bg = new Color(0);
    if (scene.background?.isColor) bg.copy(scene.background);
    else renderer.getClearColor?.(bg);
    const clear = Uint8ClampedArray.from([bg.r * 255, bg.g * 255, bg.b * 255, 255]);
    const faces = Array.from({ length: 6 }, () => {
      const data = new Uint8ClampedArray(side * side * 4);
      for (let i = 0; i < data.length; i += 4) data.set(clear, i);
      return {
        width: side,
        height: side,
        data,
        depth: new Float32Array(side * side).fill(Infinity),
      };
    });
    const ambient = new Color(0),
      objects = [];
    scene.traverseVisible((o) => {
      if (!o.layers.test(this.layers)) return;
      if (o.isAmbientLight) ambient.add(o.color.clone().multiplyScalar(o.intensity / Math.PI));
      if (o.isMesh) objects.push(o);
    });
    for (const o of objects) {
      const m = scene.overrideMaterial ?? o.material;
      if (
        !m.visible ||
        m.transparent ||
        !m.color ||
        m.isShaderMaterial ||
        m.envMap === target.texture
      )
        continue;
      const transform = new Matrix4().multiplyMatrices(view, o.matrixWorld);
      if (o.isInstancedMesh) {
        const instance = new Matrix4();
        for (let i = 0; i < o.count; i++) {
          instance.fromArray(o.instanceMatrix.array, i * 16);
          capture(o, m, instance.premultiply(transform), faces, near, far, ambient, scene.fog);
        }
      } else capture(o, m, transform, faces, near, far, ambient, scene.fog);
    }
    const cube = target.texture;
    if (
      faces.every(
        ({ data, width }, i) =>
          cube.images[i]?.width === width && data.every((x, j) => x === cube.images[i].data[j]),
      )
    )
      return;
    cube.images = faces.map(({ width, height, data }) => ({ width, height, data }));
    cube.needsUpdate = true;
    cube.needsPMREMUpdate = true;
  }
}
