import * as T from '@tide3d/three';

const tau = Math.PI * 2;
const { sin, cos, exp, pow } = Math;
// A virtual studio with large softboxes, pin strips and two coloured coves.
function studio() {
  const w = 512,
    h = 256,
    data = new Uint16Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const a = (i / w - 0.5) * tau,
        b = (j / h - 0.5) * Math.PI;
      const key =
        5.5 *
        exp(-pow((b - 0.71 + 0.22 * cos(a * 2)) / 0.23, 6)) *
        pow(0.5 + 0.5 * sin(a + 0.42), 2);
      const top = exp(-pow((b - 1.14) / 0.048, 2)) * 4;
      const warm =
        exp(-pow((b + 0.23 + 0.35 * sin(a - 0.2)) / 0.145, 4)) *
        pow(0.5 + 0.5 * cos(a - 0.85), 2) *
        4;
      const ribbon = exp(-pow((b + 0.63 + 0.28 * sin(a * 2)) / 0.042, 2)) * 2.3;
      const strip = exp(-pow(sin(a + 0.34) * 22, 2)) * exp(-b * b * 4) * 6;
      const cold = exp(-pow(sin(a - 0.68) * 3.2, 4)) * exp(-b * b * 2) * 2.2;
      const sea = exp(-pow((b + 0.74) / 0.32, 2)) * 0.84;
      const rim = exp(-pow((b - 0.22 - 0.33 * sin(2 * a)) / 0.018, 2)) * 3.1;
      const base = 0.005 + key + top + strip;
      const k = 4 * (j * w + i);
      data[k] = T.DataUtils.toHalfFloat(
        base + 0.022 * cold + 0.016 * sea + warm + 0.94 * ribbon + 0.1 * rim,
      );
      data[k + 1] = T.DataUtils.toHalfFloat(
        base + 1.1 * cold + 0.52 * sea + 0.144 * warm + 0.45 * ribbon + 0.92 * rim,
      );
      data[k + 2] = T.DataUtils.toHalfFloat(
        base * 1.08 + 0.94 * cold + 0.83 * sea + 0.25 * warm + 0.1 * ribbon + 0.93 * rim,
      );
      data[k + 3] = 0x3c00;
    }
  }
  const map = new T.DataTexture(data, w, h, T.RGBAFormat, T.HalfFloatType);
  map.mapping = T.EquirectangularReflectionMapping;
  map.needsUpdate = true;
  return map;
}

class Fold extends T.Curve {
  getPoint(u, out = new T.Vector3()) {
    const a = tau * u;
    return out.set(sin(a) + 1.87 * sin(2 * a), cos(a) - 1.87 * cos(2 * a), -1.1 * sin(3 * a));
  }
}

function sculpture() {
  const curve = new Fold();
  const steps = 384,
    sides = 96;
  const tube = new T.TubeGeometry(curve, steps, 1, sides, true);
  const { position, normal } = tube.attributes;
  const v = new T.Vector3(),
    ctr = new T.Vector3();
  for (let i = 0; i <= steps; i++) {
    const a = (tau * i) / steps;
    curve.getPointAt(i / steps, ctr);
    for (let k = 0; k <= sides; k++) {
      const id = i * (sides + 1) + k;
      const twist = (tau * k) / sides + a * 3;
      const flute = 0.014 * cos(12 * twist) + 0.006 * sin(18 * twist);
      const r = 0.724 + 0.095 * cos(6 * a) + 0.127 * sin(3 * twist) + flute;
      v.fromBufferAttribute(normal, id).multiplyScalar(r).add(ctr);
      position.setXYZ(id, v.x, v.y, v.z);
    }
  }
  tube.computeVertexNormals();
  // Weld normals where the UV charts wrap.
  const n = tube.attributes.normal;
  function share(a, b) {
    v.fromBufferAttribute(n, a).add(new T.Vector3().fromBufferAttribute(n, b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  for (let i = 0; i <= steps; i++) share((sides + 1) * i, (sides + 1) * i + sides);
  for (let j = 0; j <= sides; j++) share(j, steps * (sides + 1) + j);
  return tube;
}

function cyclorama() {
  const w = 512,
    h = 256;
  const data = new Uint8Array(w * h * 4);
  let seed = 437;
  for (let i = 0; i < w * h; i++) {
    const x = (i % w) / w - 0.5,
      y = Math.floor(i / w) / h - 0.5;
    const fog = exp(-((x + 0.21) ** 2 * 14 + (y - 0.22) ** 2 * 3)) * 1.35;
    const mist = exp(-((x - 0.195) ** 2 * 18 + (y + 0.12) ** 2 * 5));
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const grain = (seed / 2 ** 32) * 2;
    data.set(
      [
        3 + fog * 5 + mist * 17 + grain,
        6 + fog * 38 + mist * 7 + grain,
        11 + fog * 49 + mist * 24 + grain,
        255,
      ],
      4 * i,
    );
  }
  const map = new T.DataTexture(data, w, h);
  map.colorSpace = T.SRGBColorSpace;
  map.magFilter = T.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function nacre() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(33, 1, 0.1, 100);
  const studioMap = studio();
  scene.environment = studioMap;
  scene.environmentIntensity = 0.79;
  scene.background = cyclorama();
  const metal = new T.MeshPhysicalMaterial({
    color: 0x9daac5,
    metalness: 0.94,
    roughness: 0.119,
    clearcoat: 1,
    clearcoatRoughness: 19 / 255,
    iridescence: 0.98,
    iridescenceIOR: 1.59,
    iridescenceThicknessMaximum: 465,
  });
  const knot = new T.Mesh(sculpture(), metal);
  scene.add(knot);
  const pearl = new T.MeshPhysicalMaterial({
    color: 0xddeeff,
    metalness: 0.12,
    roughness: 0.06,
    iridescence: 0.68,
    iridescenceIOR: 1.63,
    transmission: 1,
    thickness: 0.57,
    ior: 1.45,
    dispersion: 1.6,
    iridescenceThicknessMaximum: 379,
    clearcoat: 0.8,
  });
  const count = 220;
  const beads = new T.InstancedMesh(new T.SphereGeometry(1, 32, 20), pearl, count);
  const temp = new T.Object3D();
  for (let i = 0; i < count; i++) {
    const angle = i * 2.399963;
    const size =
      0.009 +
      pow(0.5 + 0.5 * cos(2.12 * i), 32) * (0.099 + 0.329 * pow(0.5 + 0.5 * cos(i * 74.123), 2));
    const radius = 3.92 + 3.31 * pow(0.5 + 0.5 * cos(i * 87.692), 2);
    temp.position.set(
      cos(angle) * radius,
      sin(angle) * radius * 0.84,
      3.74 * sin(angle * 3) + 0.62 * sin(i * 97),
    );
    temp.scale.setScalar(size);
    temp.updateMatrix();
    beads.setMatrixAt(i, temp.matrix);
  }
  scene.add(beads);
  const dimensions = new T.Vector2();
  return (renderer, t, x, y) => {
    renderer.getDrawingBufferSize(dimensions);
    camera.aspect = dimensions.x / dimensions.y;
    camera.updateProjectionMatrix();
    camera.position.z =
      (16.6 - 8.36 * exp(-0.66 * t * t) + 0.79 * cos(0.95 * t)) / Math.min(1, camera.aspect * 1.16);
    knot.rotation.set(
      0.5 * sin(0.86 * t + 0.22) + y * 1.23,
      0.64 * sin(t * 0.8) + x * 2.8,
      t * 0.45 + 0.3,
    );
    metal.iridescenceThicknessMaximum = 480 + 150 * sin(0.96 * t);
    beads.rotation.set(0.32 * sin(0.67 * t) + y * 0.55, 0.3 * cos(t * 0.48) + 0.58 * x, t * -0.2);
    scene.environmentRotation.y = 0.45 * t;
    renderer.render(scene, camera);
  };
}
