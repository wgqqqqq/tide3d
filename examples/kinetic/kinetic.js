import * as T from '@tide3d/three';

const { sin, cos } = Math;

// A raised central fold and six planar facets catch light as the wind passes.
function scaleGeometry() {
  const rim = [
    [0, -0.75, 0.07],
    [0.475, -0.05, 0],
    [0.475, 0.22, 0],
    [0, 0.55, -0.05],
    [-0.475, 0.22, 0],
    [-0.475, -0.05, 0],
  ];
  const positions = [];
  for (let i = 0; i < rim.length; i++) {
    positions.push(0, 0.02, 0.14, ...rim[i], ...rim[(i + 1) % rim.length]);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

const enamel = [
  [0x184f73, 0.42, 0.41],
  [0x1b87aa, 0.25, 0.38],
  [0x23c8c0, 0.28, 0.33],
  [0x81f6d6, 0.31, 0.28],
  [0xffe9bd, 0.23, 0.37],
  [0xffb146, 0.42, 0.29],
  [0xf36632, 0.21, 0.39],
  [0xd0334d, 0.32, 0.36],
  [0x7b2656, 0.33, 0.42],
  [0x38265b, 0.27, 0.43],
  [0x183060, 0.35, 0.36],
];
const stripes = [0, 1, 1, 2, 2, 2, 3, 4, 5, 6, 6, 7, 8, 9, 10, 10, 10, 0, 1, 2, 3, 3, 4, 5, 5];

// Same motion as the scalar reference below. Only the sample knows this wave.
function waves(Batch, width) {
  return new Batch(({ attribute, time }) => {
    const u = attribute('u'),
      v = attribute('v');
    const shift = v.mul(6).add(time).sin().mul(0.021);
    const swell = u.mul(8).add(v.mul(2)).sub(time.mul(1.64));
    const gust = u.mul(13).sub(v.mul(7)).add(time.mul(2.2));
    const a = swell.sin(),
      b = swell.cos(),
      c = gust.sin(),
      d = gust.cos();
    return {
      position: [
        u.add(shift).mul(width),
        v.mul(0.41).add(a.mul(0.052)).add(c.mul(0.012)).mul(width),
        b.mul(0.069).sub(d.mul(0.025)).mul(width),
      ],
      rotation: [c.mul(0.58).add(0.17).sub(a.mul(0.29)), a.mul(0.49).add(d.mul(0.4)), 0],
      order: 'YXZ',
    };
  });
}

export function createKinetic(renderer, count = 5000, useBatch = true) {
  if (!Number.isSafeInteger(count) || count <= 0)
    throw RangeError('Expected a positive instance count');
  const scene = new T.Scene();
  scene.background = new T.Color(0x071223);
  const camera = new T.PerspectiveCamera(21);
  const size = new T.Vector2();
  const key = new T.DirectionalLight(0xffeddc, 3.2);
  key.position.set(-4, 6, 5);
  const edge = new T.DirectionalLight(0x9fdfff, 2.6);
  edge.position.set(6, 0, 2);
  scene.add(key, edge, new T.HemisphereLight(0xdcf5ff, 0xa0b0ff, 1.4));

  const geometry = scaleGeometry();
  const materials = enamel.map(
    ([color, metalness, roughness]) => new T.MeshStandardMaterial({ color, metalness, roughness }),
  );
  const rows = Math.max(1, Math.round(Math.sqrt(count / 2)));
  const width = count / rows;
  const Batch = useBatch && Reflect.get(T, 'TransformBatch');
  const poses = Batch && waves(Batch, width);
  const bands = [];
  for (let j = 0; j < rows; j++) {
    const length = Math.floor(((j + 1) * count) / rows) - Math.floor((j * count) / rows);
    const material = materials[stripes[j % stripes.length]];
    const band = new T.InstancedMesh(geometry, material, length);
    band.instanceMatrix.setUsage(T.DynamicDrawUsage);
    // All rows remain in view. Their first-frame bounds would go stale as the waves travel.
    band.frustumCulled = false;
    if (poses)
      poses.bind(band, {
        u: Float64Array.from({ length }, (_, i) => (i + (j % 2 ? 0.75 : 0.25)) / length - 0.5),
        v: (j + 0.5) / rows - 0.5,
      });
    scene.add(band);
    bands.push(band);
  }

  const matrix = new T.Matrix4();
  return function draw(timeSeconds) {
    renderer.getDrawingBufferSize(size);
    camera.aspect = size.x / size.y;
    camera.position.z = Math.max(1.8, 3.16 / camera.aspect) * Math.max(width, 4);
    camera.near = 0.5 * camera.position.z;
    camera.far = 1.5 * camera.position.z;
    camera.updateProjectionMatrix();

    if (poses) poses.time = timeSeconds;
    else
      for (let j = 0; j < rows; j++) {
        const band = bands[j];
        const v = (j + 0.5) / rows - 0.5;
        const shift = 0.021 * sin(6 * v + timeSeconds);
        const stagger = j % 2 ? 0.75 : 0.25;
        for (let i = 0; i < band.count; i++) {
          const u = (i + stagger) / band.count - 0.5;
          const swell = 8 * u + 2 * v - 1.64 * timeSeconds;
          const gust = 13 * u - 7 * v + 2.2 * timeSeconds;
          const a = sin(swell),
            b = cos(swell);
          const c = sin(gust),
            d = cos(gust);
          const x = width * (u + shift);
          const y = width * (0.41 * v + 0.052 * a + 0.012 * c);
          const z = width * (0.069 * b - 0.025 * d);
          const pitch = 0.17 + 0.58 * c - 0.29 * a;
          const yaw = 0.49 * a + 0.4 * d;
          const sx = sin(pitch),
            cx = cos(pitch);
          const sy = sin(yaw),
            cy = cos(yaw);
          // Ry * Rx. Reuse one matrix across all rows and frames.
          // prettier-ignore
          matrix.set(
          cy, sy * sx, sy * cx, x,
          0, cx, -sx, y,
          -sy, cy * sx, cy * cx, z,
          0, 0, 0, 1,
        );
          band.setMatrixAt(i, matrix);
        }
        band.instanceMatrix.needsUpdate = true;
      }
    renderer.render(scene, camera);
  };
}
