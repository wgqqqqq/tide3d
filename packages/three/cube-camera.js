// Small, depth-tested CPU reflection captures. The live cube has the same
// face order as the renderer. A stable revision skips Rust probe filtering.
import {
  CubeCamera as CoreCamera,
  CubeTexture,
  Texture,
  LinearSRGBColorSpace,
  EquirectangularReflectionMapping,
  DataUtils,
  HalfFloatType,
  FrontSide,
  BackSide,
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
import { instanceSource } from './instances.js';

// A procedural sky has no CPU face pixels. Keep a detached recipe until
// the renderer needs the cube, exactly as for an explicit PMREM snapshot.
const skyCaptures = new WeakMap();
export const capturedSky = (cube) => skyCaptures.get(cube);
export function skySnapshot(atmosphere, sigma = 0) {
  const map = new Texture({ width: 256, height: 256, atmosphere, sigma });
  map.mapping = EquirectangularReflectionMapping;
  map.colorSpace = LinearSRGBColorSpace;
  map.type = HalfFloatType;
  map.userData.tideProbe = true;
  map.needsUpdate = true;
  return map;
}

export class WebGLCubeRenderTarget extends WebGLRenderTarget {
  constructor(size = 1, options = {}) {
    super(size, size, options);
    if (
      !Number.isSafeInteger(size) ||
      size < 1 ||
      ![UnsignedByteType, HalfFloatType].includes(this.texture.type) ||
      this.texture.format !== RGBAFormat ||
      this.textures.length !== 1 ||
      this.depthTexture ||
      options.colorSpace
    )
      throw Error('Probe capture requires a single linear RGBA8 or RGBA16F cube');
    this.isWebGLCubeRenderTarget = true;
    const type = this.texture.type;
    this.texture = new CubeTexture();
    this.texture.type = type;
    this.texture.isRenderTargetTexture = true;
    this.texture.isDynamicProbeTexture = true;
    this.texture.renderTarget = this;
  }
  dispose() {
    skyCaptures.delete(this.texture);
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

// The point and face normal are both in probe space. The inverse projection
// uses the same depth and clipping convention as the cube rasterizer.
function illuminate(face, x, y, z, paint) {
  const { normal, point, delta, lighting, irradiance, contribution } = paint;
  const u = ((2 * x + 1) / face.width - 1) * z;
  const v = ((2 * y + 1) / face.width - 1) * z;
  switch (face.axis) {
    case 0:
      point.set(z, -v, -u);
      break;
    case 1:
      point.set(-z, -v, u);
      break;
    case 2:
      point.set(u, z, v);
      break;
    case 3:
      point.set(u, -z, -v);
      break;
    case 4:
      point.set(u, -v, z);
      break;
    default:
      point.set(-u, -v, -z);
  }
  irradiance.copy(lighting.ambient);
  for (const l of lighting.direct) {
    let gain = 1;
    if (l.axis) delta.copy(l.axis);
    else {
      delta.subVectors(l.position, point);
      const d = delta.length();
      if (d <= 0 || (l.distance > 0 && d >= l.distance)) continue;
      gain = 1 / Math.max(0.01, d ** l.decay);
      if (l.distance > 0) gain *= (1 - (d / l.distance) ** 4) ** 2;
      delta.multiplyScalar(1 / d);
    }
    const nl = Math.max(0, delta.dot(normal));
    irradiance.add(contribution.copy(l.color).multiplyScalar(nl * gain));
  }
  paint.ink.multiply(irradiance);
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
      if (paint.lighting) illuminate(face, x, y, z, paint);
      face.depth[i] = z;
      ink.add(emission);
      if (fog?.isFogExp2) ink.lerp(fog.color, 1 - Math.exp(-((z * fog.density) ** 2)));
      if (face.hdr) {
        face.data[i * 4] = DataUtils.toHalfFloat(Math.min(ink.r, 65504));
        face.data[i * 4 + 1] = DataUtils.toHalfFloat(Math.min(ink.g, 65504));
        face.data[i * 4 + 2] = DataUtils.toHalfFloat(Math.min(ink.b, 65504));
        continue;
      }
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
  const lighting = !material.isMeshBasicMaterial && light.direct.length ? light : null;
  if (!material.isMeshBasicMaterial && !lighting) base.multiply(light.ambient);
  const ink = new Color(),
    texel = new Color();
  const uv = attributes.uv;
  const map = uv && imageFor(material.map);
  const emission =
    material.emissive?.clone().multiplyScalar(material.emissiveIntensity) ?? new Color(0);
  if (map && material.map.matrixAutoUpdate) material.map.updateMatrix();
  const paint = {
    map,
    lighting,
    normal: new Vector3(),
    point: new Vector3(),
    delta: new Vector3(),
    irradiance: new Color(),
    contribution: new Color(),
    base,
    ink,
    texel,
    emission,
    material,
    coord: new Vector2(),
    fog: material.fog ? fog : null,
    srgb: material.map?.colorSpace === SRGBColorSpace,
  };
  const mirrored = transform.determinant() < 0;
  for (let i = drawRange.start; i + 2 < end; i += 3) {
    const j = index ? index.getX(i) : i,
      k = index ? index.getX(i + 1) : i + 1,
      l = index ? index.getX(i + 2) : i + 2;
    const A = vertex(j),
      B = vertex(k),
      C = vertex(l);
    const n = paint.normal.crossVectors(a.subVectors(B, A), b.subVectors(C, A));
    if (mirrored) n.negate();
    const front = n.dot(A) < 0;
    if (front ? material.side === BackSide : material.side === FrontSide) continue;
    if (!front) n.negate();
    n.normalize();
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
    const hdr = target.texture.type === HalfFloatType;
    const side = Math.min(hdr ? 256 : 64, target.width);
    if (hdr && side === 256) {
      let sky,
        other = false;
      scene.traverseVisible((o) => {
        if (!o.layers.test(this.layers) || !o.material?.visible) return;
        if (o.isSky && o.tideAtmosphere && !sky) sky = o;
        else if (o.isMesh && o.material.envMap !== target.texture) other = true;
      });
      const e = view.elements;
      if (sky && !other && e[0] === 1 && e[5] === 1 && e[10] === 1) {
        const params = sky.tideAtmosphere();
        const previous = skyCaptures.get(target.texture);
        if (previous && params.every((x, i) => x === previous.image.atmosphere[i])) return;
        skyCaptures.set(target.texture, skySnapshot(params));
        target.texture.images = [];
        target.texture.needsUpdate = true;
        target.texture.needsPMREMUpdate = true;
        return;
      }
    }
    const bg = new Color(0);
    if (scene.background?.isColor) bg.copy(scene.background);
    else renderer.getClearColor?.(bg);
    const clear = hdr
      ? [bg.r, bg.g, bg.b, 1].map(DataUtils.toHalfFloat)
      : Uint8ClampedArray.from([bg.r * 255, bg.g * 255, bg.b * 255, 255]);
    const faces = Array.from({ length: 6 }, (_, axis) => {
      const Type = hdr ? Uint16Array : Uint8ClampedArray;
      const data = new Type(side * side * 4);
      for (let i = 0; i < data.length; i += 4) data.set(clear, i);
      return {
        axis,
        hdr,
        width: side,
        height: side,
        data,
        depth: new Float32Array(side * side).fill(Infinity),
      };
    });
    const lighting = { ambient: new Color(0), direct: [] },
      objects = [];
    scene.traverseVisible((o) => {
      if (!o.layers.test(this.layers)) return;
      if (o.isLight) {
        const color = o.color.clone().multiplyScalar(o.intensity / Math.PI);
        if (o.isAmbientLight) lighting.ambient.add(color);
        if (o.isPointLight || o.isDirectionalLight) {
          const position = o.getWorldPosition(new Vector3()).applyMatrix4(view);
          const axis = o.isDirectionalLight
            ? position.sub(o.target.getWorldPosition(new Vector3()).applyMatrix4(view)).normalize()
            : null;
          lighting.direct.push({ color, position, axis, distance: o.distance, decay: o.decay });
        }
      }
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
        // A bound stream leaves instanceMatrix at its pre-binding values.
        // Do not publish a reflection of those stale transforms.
        if (o.count && o[instanceSource])
          throw Error('CPU CubeCamera capture cannot read bound instances. Exclude them with layers.');
        const instance = new Matrix4();
        for (let i = 0; i < o.count; i++) {
          instance.fromArray(o.instanceMatrix.array, i * 16);
          capture(o, m, instance.premultiply(transform), faces, near, far, lighting, scene.fog);
        }
      } else capture(o, m, transform, faces, near, far, lighting, scene.fog);
    }
    const cube = target.texture;
    skyCaptures.delete(cube);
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
