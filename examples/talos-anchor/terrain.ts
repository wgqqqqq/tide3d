import * as T from '@tide3d/three';
import { UNIT_BOX } from './batch';
import { seeded, type Palette } from './materials';

export interface TerrainAnimation {
  update(time: number): void;
}

// Sharp hexagonal crystal spire geometry tapering to a faceted point.
function crystalGeometry() {
  // Broken hexagonal prisms with a slanted facet at the tip.
  const edges: T.Vector3[][] = [];
  for (const [radius, height] of [
    [0.56, -0.12],
    [0.34, 1.74],
    [0.23, 2.61],
    [0.014, 3.1],
  ]) {
    edges.push(
      Array.from({ length: 6 }, (_, i) => {
        const a = (i * Math.PI) / 3;
        const x = radius * Math.cos(a);
        return new T.Vector3(
          x + height * 0.036,
          height + (height > 2 ? x : 0),
          Math.sin(a) * radius,
        );
      }),
    );
  }
  const triangles: T.Vector3[] = [];
  for (let j = 1; j < edges.length; j++) {
    const a = edges[j - 1],
      b = edges[j];
    for (let i = 0; i < 6; i++) {
      const k = (i + 1) % 6;
      triangles.push(a[i], b[i], a[k], b[i], b[k], a[k]);
    }
  }
  // Seal both end caps so a grazing view cannot see through the mineral.
  for (let i = 1; i < 5; i++) {
    triangles.push(edges[0][0], edges[0][i], edges[0][i + 1]);
    triangles.push(edges[3][0], edges[3][i + 1], edges[3][i]);
  }
  const geo = new T.BufferGeometry().setFromPoints(triangles);
  geo.computeVertexNormals();
  return geo;
}

// Three nested escarpments. Split into sectors for camera culling, with
// finer sampling on the northern slopes seen from the four main overlooks.
function buildValley(root: T.Group, p: Palette) {
  const stone = p.cliff;
  stone.vertexColors = true;
  stone.normalScale.setScalar(0.38);
  stone.metalness = 0.04;
  const random = seeded(7717);
  const field = Float32Array.from({ length: 391 }, () => random() * 2 - 1);
  function noise(u: number, count: number) {
    const x = (u - Math.floor(u)) * count;
    const i = Math.floor(x);
    const j = (i + 1) % count;
    const t = x - i;
    return field[i] + (field[j] - field[i]) * t;
  }
  const peak = (x: number) => Math.exp(-x * x);
  const borders: { ridge: T.BufferGeometry; left: number[]; right: number[] }[] = [];
  for (let sector = 0; sector < 8; sector++) {
    const positions: number[] = [],
      colors: number[] = [],
      uv: number[] = [];
    const indices: number[] = [],
      left: number[] = [],
      right: number[] = [];
    for (let layer = 0; layer < 3; layer++) {
      const cols = sector >= 2 && sector <= 5 ? 144 - layer * 16 : 32;
      const rows = 14 - layer * 3;
      for (let i = 0; i <= cols; i++) {
        const u = (sector + i / cols) / 8;
        const a = (u - 0.5) * 2 * Math.PI;
        const x = Math.sin(a),
          z = -Math.cos(a);
        const s = u + 0.278 * layer;
        // Two high shoulders frame a lower saddle below the gantry span.
        const shoulders =
          peak((a + 0.37 - layer * 0.07) / 0.23) +
          peak((a - 1.34 + layer * 0.13) / 0.22) +
          peak((a + 1.26) / 0.38);
        const crest =
          0.55 * noise(s, 19) +
          0.31 * noise(s, 43) +
          0.2 * noise(s, 94) +
          0.11 * noise(s, 217) +
          0.06 * noise(s, 391);
        const height = (9 + layer * 6) * (1 + 0.85 * shoulders + 0.68 * crest);
        const distance = 48 + 25 * layer + 6 * noise(s, 11) + 4 * noise(s, 32);
        for (let j = 0; j <= rows; j++) {
          const t = j / rows;
          const y = -1.5 + (height + 1.5) * t;
          // Leaning fissures cut across bedding planes, widening toward
          // the scree slope at the base. Keep the middle face nearly vertical.
          const q = s + 0.00045 * y + 0.0016 * Math.sin(y * 0.43 + 24 * a);
          const gully = Math.abs(noise(q, 87)) + 0.5 * Math.abs(noise(q, 222));
          const bed = y + 1.8 * noise(s, 17) + 0.32 * noise(s, 68);
          const shelf = Math.sin(1.7 * bed + 0.8 * Math.cos(bed));
          const foot = Math.max(0, 1 - t * 2.7);
          const r =
            distance +
            (5 + 3 * layer) * (t ** 6 - 1.7 * foot * foot) +
            1.8 * t +
            4 * gully +
            0.4 * shelf +
            0.38 * noise(s + t * 0.04, 277);
          const chalk = layer > 0 && y > 20 ? peak((bed - 25 - 3 * layer) / 1.35) : 0;
          const frost = layer === 2 ? Math.min(1, Math.max(0, (y - 30 - 8 * gully) / 4)) : 0;
          const tone = (0.12 + 0.065 * t - 0.065 * gully + 0.022 * shelf) * (1 - 0.5 * foot);
          const bright = 0.14 * chalk + 0.47 * frost;
          const k = positions.length / 3;
          if (i === 0) left.push(k);
          if (i === cols) right.push(k);
          positions.push(x * r, y, z * r);
          colors.push(0.76 * tone + bright, 0.9 * tone + bright, tone + bright);
          uv.push(u * (8 + 4 * layer), bed / 36);
          if (i && j) {
            const b = k - rows - 1;
            indices.push(b - 1, k - 1, b, b, k - 1, k);
          }
        }
      }
    }
    const ridge = new T.BufferGeometry();
    ridge.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
    ridge.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    ridge.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    ridge.setIndex(indices);
    ridge.computeVertexNormals();
    borders.push({ ridge, left, right });
    root.add(new T.Mesh(ridge, stone));
  }
  // Match shading at shared meridians, even where the grid density changes.
  const normal = new T.Vector3(),
    other = new T.Vector3();
  borders.forEach(({ ridge, right }, i) => {
    const next = borders[(i + 1) % borders.length];
    const a = ridge.attributes.normal,
      b = next.ridge.attributes.normal;
    right.forEach((j, row) => {
      const k = next.left[row];
      normal.fromBufferAttribute(a, j).add(other.fromBufferAttribute(b, k)).normalize();
      a.setXYZ(j, normal.x, normal.y, normal.z);
      b.setXYZ(k, normal.x, normal.y, normal.z);
    });
  });
}

// Wet industrial concrete apron, stepped basalt highland valley ridges,
// dramatic obsidian-and-amber Originium crystal formations with rising motes,
// and colossal distant Talos-II mega-gantry silhouettes on the horizon.
export function buildTerrain(scene: T.Scene, staticStage: T.Group, p: Palette): TerrainAnimation {
  const root = new T.Group();
  scene.add(root);

  // Main rain-dampened industrial concrete apron (38m x 38m at y = 0).
  const apron = new T.Mesh(new T.PlaneGeometry(38, 38), p.concrete);
  apron.rotation.x = -Math.PI / 2;
  apron.receiveShadow = true;
  staticStage.add(apron);

  // Crisp Endfield safety-yellow apron border strips & taxiway chevrons.
  for (const z of [-12.2, 12.2]) {
    const b = new T.Mesh(UNIT_BOX, p.hazard);
    b.position.set(0, 0.025, z);
    b.scale.set(27.5, 0.05, 0.48);
    b.receiveShadow = true;
    staticStage.add(b);
  }
  for (const x of [-13.8, 13.8]) {
    const b = new T.Mesh(UNIT_BOX, p.hazard);
    b.position.set(x, 0.025, 0);
    b.scale.set(0.48, 0.05, 24.5);
    b.receiveShadow = true;
    staticStage.add(b);
  }
  // Low concrete jersey barriers along the pad perimeter for architectural framing.
  const barrierPositions: [number, number, number][] = [
    [-9.2, 12.3, 0],
    [-4.2, 12.3, 0],
    [4.6, 12.3, 0],
    [9.4, 12.3, 0],
    [-13.9, -6.5, Math.PI / 2],
    [-13.9, 1.5, Math.PI / 2],
    [13.9, -7.2, Math.PI / 2],
    [13.9, 7.6, Math.PI / 2],
  ];
  for (const [bx, bz, ry] of barrierPositions) {
    const m = new T.Mesh(UNIT_BOX, p.armorSlate);
    m.position.set(bx, 0.36, bz);
    m.scale.set(3.4, 0.72, 0.62);
    m.rotation.y = ry;
    m.castShadow = true;
    m.receiveShadow = true;
    staticStage.add(m);
    for (const side of [-1, 1]) {
      const band = new T.Mesh(UNIT_BOX, p.yellow);
      band.rotation.y = ry;
      band.position.set(side * 1.28, 0.38, 0).applyAxisAngle(new T.Vector3(0, 1, 0), ry);
      band.position.x += bx;
      band.position.z += bz;
      band.scale.set(0.18, 0.71, 0.64);
      staticStage.add(band);
    }
  }

  // Outer highland valley floor extending into the atmospheric fog.
  const outerGround = new T.Mesh(new T.PlaneGeometry(340, 340), p.basalt);
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.14;
  outerGround.receiveShadow = true;
  staticStage.add(outerGround);

  buildValley(root, p);
  const rockGeo = new T.IcosahedronGeometry(1, 2);
  const attr = rockGeo.getAttribute('position');
  for (let i = 0; i < attr.count; i++) {
    const x = attr.getX(i),
      y = attr.getY(i),
      z = attr.getZ(i);
    const r = 0.94 + 0.18 * Math.sin(7 * x - 9 * y) * Math.cos(11 * z + 5 * y);
    attr.setXYZ(i, r * x, r * y, r * z);
  }
  rockGeo.computeVertexNormals();
  const chips = new T.IcosahedronGeometry(1);
  const temp = new T.Object3D();

  // Dramatic Originium Crystal Clusters (源石晶簇群): glossy obsidian spires
  // erupting around glowing molten-amber inner crystal hearts.
  const spireGeo = crystalGeometry();
  const haloGeo = new T.PlaneGeometry(4.8, 4.8);
  const clusterSpecs: { x: number; z: number; scale: number; count: number; seed: number }[] = [
    // Left-foreground hero Originium outcrop (reflects directly in the wet apron!).
    { x: -8.2, z: 4.8, scale: 1.28, count: 14, seed: 101 },
    // Right-flank industrial vein feeding the conveyor bridge.
    { x: 15.2, z: 2.2, scale: 1.38, count: 16, seed: 207 },
    // Mid-left flanking outcrop behind the stabilizer leg.
    { x: -13.2, z: -3.2, scale: 1.12, count: 11, seed: 313 },
    // Rear-right crystal ridge glowing behind the refinery.
    { x: 8.6, z: -14.2, scale: 1.45, count: 14, seed: 419 },
    // Foreground right accent cluster.
    { x: 7.4, z: 9.2, scale: 0.92, count: 10, seed: 521 },
  ];

  const obsidianMatrices: T.Matrix4[] = [];
  const glowMatrices: T.Matrix4[] = [];
  const moteSpecs: { baseX: number; baseZ: number; phase: number; speed: number }[] = [];

  for (const cluster of clusterSpecs) {
    const crnd = seeded(cluster.seed);
    // Rocky basalt collar around the base of each crystal eruption.
    const baseRock = new T.Mesh(rockGeo, p.basalt);
    baseRock.position.set(cluster.x, 0.25 * cluster.scale, cluster.z);
    baseRock.scale.set(2.3 * cluster.scale, 0.85 * cluster.scale, 2.1 * cluster.scale);
    baseRock.rotation.y = crnd() * Math.PI * 2;
    baseRock.castShadow = true;
    baseRock.receiveShadow = true;
    staticStage.add(baseRock);
    const debris = seeded(cluster.seed + 27);
    for (let j = 0; j < 72; j++) {
      const a = j * 2.4;
      const r = 1.55 + debris() * 1.25;
      const size = (0.055 + debris() ** 2 * 0.56) * cluster.scale * (3.1 - r);
      const shard = new T.Mesh(chips, j % 7 === 0 ? p.obsidian : p.basalt);
      shard.position.set(
        cluster.x + Math.cos(a) * r * cluster.scale,
        size * 0.25,
        cluster.z + Math.sin(a) * r * cluster.scale,
      );
      shard.scale.set(1.35 * size, size * (0.5 + debris()), 0.82 * size);
      shard.rotation.set(0.3, -a, 0.25 - debris());
      shard.castShadow = shard.receiveShadow = true;
      staticStage.add(shard);
    }

    for (let i = 0; i < cluster.count; i++) {
      const a = (i / cluster.count) * Math.PI * 2 + (crnd() - 0.5) * 0.45;
      const r = i < 3 ? crnd() * 0.45 : 0.65 + crnd() * 1.45 * cluster.scale;
      const tilt = i < 3 ? 0.08 + crnd() * 0.22 : 0.28 + crnd() * 0.55;
      const height = (i < 3 ? 1.15 : 0.55 + crnd() * 0.85) * cluster.scale;
      const width = (0.58 + crnd() * 0.55) * cluster.scale;

      temp.position.set(cluster.x + Math.cos(a) * r, 0.1, cluster.z + Math.sin(a) * r);
      temp.rotation.set(Math.sin(a) * tilt, a, -Math.cos(a) * tilt);
      temp.scale.set(width, height, width);
      temp.updateMatrix();

      if (i < 3 && i % 2 === 0) {
        temp.scale.set(width * 0.72, height * 0.76, width * 0.72);
        temp.updateMatrix();
        glowMatrices.push(temp.matrix.clone());
      } else if (i % 5 === 0) {
        temp.scale.set(width * 0.65, height * 0.68, width * 0.65);
        temp.updateMatrix();
        glowMatrices.push(temp.matrix.clone());
      } else {
        obsidianMatrices.push(temp.matrix.clone());
      }
    }

    for (let i = 0; i < 20; i++) {
      const a = i * 2.4;
      const radius = (1.3 + debris() * 0.7) * cluster.scale;
      const size = (0.18 + 0.26 * debris()) * cluster.scale;
      temp.position.set(cluster.x + Math.cos(a) * radius, 0.1, cluster.z + Math.sin(a) * radius);
      temp.rotation.set(Math.sin(a) * 0.6, a, -Math.cos(a) * 0.6);
      temp.scale.set(size * 0.54, size, size * 0.68);
      temp.updateMatrix();
      (i % 4 ? obsidianMatrices : glowMatrices).push(temp.matrix.clone());
    }

    // Soft volumetric amber heart halo above each crystal cluster.
    for (let k = 0; k < 2; k++) {
      const halo = new T.Mesh(haloGeo, p.amberHalo);
      halo.position.set(cluster.x, 1.9 * cluster.scale, cluster.z);
      halo.rotation.y = (k * Math.PI) / 2 + 0.35;
      halo.scale.setScalar(cluster.scale * 0.9);
      staticStage.add(halo);
    }

    // Slowly rising glowing Originium dust motes.
    for (let k = 0; k < 8; k++) {
      moteSpecs.push({
        baseX: cluster.x + (crnd() - 0.5) * 3.4 * cluster.scale,
        baseZ: cluster.z + (crnd() - 0.5) * 3.4 * cluster.scale,
        phase: crnd() * Math.PI * 2,
        speed: 0.22 + crnd() * 0.18,
      });
    }
  }

  const obsidianMesh = new T.InstancedMesh(spireGeo, p.obsidian, obsidianMatrices.length);
  obsidianMesh.castShadow = true;
  obsidianMesh.receiveShadow = true;
  obsidianMesh.frustumCulled = false;
  obsidianMatrices.forEach((m, i) => obsidianMesh.setMatrixAt(i, m));
  obsidianMesh.instanceMatrix.needsUpdate = true;
  root.add(obsidianMesh);

  const glowMesh = new T.InstancedMesh(spireGeo, p.originiumGlow, glowMatrices.length);
  glowMesh.castShadow = false;
  glowMesh.frustumCulled = false;
  glowMatrices.forEach((m, i) => glowMesh.setMatrixAt(i, m));
  glowMesh.instanceMatrix.needsUpdate = true;
  root.add(glowMesh);

  const moteMesh = new T.InstancedMesh(
    new T.OctahedronGeometry(0.044, 0),
    p.originiumGlow,
    moteSpecs.length,
  );
  moteMesh.frustumCulled = false;
  root.add(moteMesh);

  // Colossal Distant Talos-II Mega-Structures (巨构天际线).
  function addMegaPylon(x: number, z: number, height: number, width: number, yaw: number) {
    const g = new T.Group();
    g.position.set(x, 0, z);
    g.rotation.y = yaw;
    const body = new T.Mesh(UNIT_BOX, p.distantSteel);
    body.scale.set(width, height, width * 0.65);
    body.position.y = height * 0.5 - 2;
    g.add(body);
    const arm = new T.Mesh(UNIT_BOX, p.distantSteel);
    arm.scale.set(width * 2.6, width * 0.42, width * 0.45);
    arm.position.set(width * 0.7, height * 0.82, 0);
    g.add(arm);
    const lightStrip = new T.Mesh(UNIT_BOX, p.protocolCyan);
    lightStrip.scale.set(width * 0.16, height * 0.45, width * 0.7);
    lightStrip.position.set(0, height * 0.55, 0);
    g.add(lightStrip);
    staticStage.add(g);
  }

  addMegaPylon(-54, -92, 82, 10, 0.32);
  addMegaPylon(48, -104, 68, 9.5, -0.24);
  addMegaPylon(82, -88, 56, 8.5, -0.45);

  const skyBridge = new T.Mesh(UNIT_BOX, p.distantSteel);
  skyBridge.scale.set(92, 4.2, 5.5);
  skyBridge.position.set(42, 32, -100);
  skyBridge.rotation.y = -0.18;
  staticStage.add(skyBridge);

  return {
    update(time: number) {
      for (let i = 0; i < moteSpecs.length; i++) {
        const m = moteSpecs[i];
        const lift = (((time * m.speed + m.phase) % 1) + 1) % 1;
        temp.position.set(
          m.baseX + Math.sin(time * 1.1 + m.phase) * 0.35,
          0.7 + lift * 5.8,
          m.baseZ + Math.cos(time * 0.9 + m.phase) * 0.35,
        );
        const fade = Math.sin(lift * Math.PI);
        temp.scale.setScalar(0.45 + fade * 0.95);
        temp.rotation.set(0, time * 1.4 + m.phase, 0);
        temp.updateMatrix();
        moteMesh.setMatrixAt(i, temp.matrix);
      }
      moteMesh.instanceMatrix.needsUpdate = true;
    },
  };
}
