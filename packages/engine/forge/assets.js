// L3 Complete Parametric Industrial Assets: Shipping Container & Instanced Container Yard.
// Outputs standard @tide3d/three Groups/Meshes/InstancedMeshes with LOD, colliders,
// interactive doors, cache-backed resource sharing, and deterministic bake recipes.
import {
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Vector3,
} from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import { DecalAtlas, Decals } from './decals.js';
import { Geometry } from './geometry.js';
import { Materials } from './materials.js';
import { Parts } from './parts.js';
import { clamp01, createRng, normalizeSeed } from './seed.js';

const DEFAULT_YARD_PALETTE = [
  '#245680', // Tide Maritime Blue
  '#7d2c22', // Oxide Cargo Red
  '#1f5c4d', // Evergreen Sea Green
  '#b57422', // Industrial Ochre
  '#42515f', // Harbor Slate Steel
  '#994320', // Burnt Container Orange
];

const DEFAULT_YARD_LINES = [
  { logo: 'TIDE SHIPPING', prefix: 'TIDU', accentColor: '#e8a23b' },
  { logo: 'NORTHSEA LINE', prefix: 'NSLU', accentColor: '#e4583c' },
  { logo: 'PACIFIC CARGO', prefix: 'PCGU', accentColor: '#58c4b8' },
  { logo: 'HARBOR FREIGHT', prefix: 'HFRU', accentColor: '#f0c64e' },
  { logo: 'MERIDIAN BULK', prefix: 'MBKU', accentColor: '#8eb4d8' },
  { logo: 'ATLAS LOGISTICS', prefix: 'ATLU', accentColor: '#e88b48' },
];

function lerpAngle(current, target, alpha) {
  return current + (target - current) * Math.min(1, alpha);
}

// Build a single merged high-detail corrugated container hull geometry for instanced yards.
// Bottom sits at y = 0, centered on X/Z.
function buildInstancedContainerHullGeometry(length, width, height, { cache, detail = 'near' } = {}) {
  if (detail === 'far') {
    return Geometry.box(length, height, width)
      .bevel(0.06)
      .translate(0, height / 2, 0)
      .boxProjectUV(3.0)
      .build({ cache });
  }

  const railH = 0.16;
  const railT = 0.14;
  const wallH = height - railH * 2;
  const postW = 0.16;
  const innerL = length - postW * 2;
  const innerW = width - postW * 2;
  const halfL = length / 2;
  const halfW = width / 2;
  const midY = height / 2;

  // Corrugated sides + front + rear closed doors + corrugated roof + perimeter frame
  const parts = [
    // +Z side corrugated sheet
    Geometry.panel(innerL, wallH, 0.03)
      .corrugate({ spacing: 0.28, depth: 0.038, margin: 0.1, bothSides: false })
      .translate(0, midY, halfW - 0.055)
      .uvScale(length / 4, 1),
    // -Z side corrugated sheet
    Geometry.panel(innerL, wallH, 0.03)
      .corrugate({ spacing: 0.28, depth: 0.038, margin: 0.1, bothSides: false })
      .rotateY(Math.PI)
      .translate(0, midY, -halfW + 0.055)
      .uvScale(length / 4, 1),
    // -X front corrugated wall
    Geometry.panel(innerW, wallH, 0.03)
      .corrugate({ spacing: 0.26, depth: 0.034, margin: 0.08, bothSides: false })
      .rotateY(-Math.PI / 2)
      .translate(-halfL + 0.055, midY, 0),
    // +X rear closed double doors with subtle central seam
    Geometry.box(0.07, wallH, innerW * 0.495)
      .bevel(0.012)
      .translate(halfL - 0.055, midY, -innerW * 0.252),
    Geometry.box(0.07, wallH, innerW * 0.495)
      .bevel(0.012)
      .translate(halfL - 0.055, midY, innerW * 0.252),
    // Corrugated roof
    Geometry.panel(innerL, innerW, 0.03)
      .corrugate({ spacing: 0.34, depth: 0.024, margin: 0.12, bothSides: false })
      .rotateX(-Math.PI / 2)
      .translate(0, height - 0.045, 0)
      .uvScale(length / 4, 1),
    // Bottom floor plate
    Geometry.box(length - 0.06, 0.08, width - 0.06).translate(0, 0.04, 0),
    // Top & bottom side rails
    Geometry.box(innerL, railH, railT).bevel(0.012).translate(0, height - railH / 2, halfW - railT / 2),
    Geometry.box(innerL, railH, railT).bevel(0.012).translate(0, height - railH / 2, -halfW + railT / 2),
    Geometry.box(innerL, railH, railT).bevel(0.012).translate(0, railH / 2, halfW - railT / 2),
    Geometry.box(innerL, railH, railT).bevel(0.012).translate(0, railH / 2, -halfW + railT / 2),
    // Front & rear header/sill beams
    Geometry.box(railT, railH, innerW).bevel(0.012).translate(-halfL + railT / 2, height - railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.012).translate(-halfL + railT / 2, railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.012).translate(halfL - railT / 2, height - railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.012).translate(halfL - railT / 2, railH / 2, 0),
    // 4 vertical corner posts
    Geometry.box(postW, wallH, postW).bevel(0.012).translate(-halfL + postW / 2, midY, -halfW + postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.012).translate(-halfL + postW / 2, midY, halfW - postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.012).translate(halfL - postW / 2, midY, -halfW + postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.012).translate(halfL - postW / 2, midY, halfW - postW / 2),
  ];

  let builder = parts[0];
  for (let i = 1; i < parts.length; i++) builder = builder.merge(parts[i]);
  return builder.build({ cache });
}

// Merged hardware geometry (8 ISO corner castings + 4 rear vertical locking bars) for instanced yards.
function buildInstancedHardwareGeometry(length, width, height, { cache } = {}) {
  const halfL = length / 2;
  const halfW = width / 2;
  const cw = 0.18,
    ch = 0.165,
    cd = 0.18;
  const parts = [];
  for (const sx of [-1, 1]) {
    for (const sy of [0, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(
          Geometry.box(cw, ch, cd)
            .bevel(0.012)
            .translate(
              sx * (halfL - cw / 2 + 0.005),
              sy === 0 ? ch / 2 : height - ch / 2,
              sz * (halfW - cd / 2 + 0.005),
            ),
        );
      }
    }
  }
  // 4 rear locking rods on +X face
  const rodH = height - 0.24;
  for (const zOff of [-0.78, -0.26, 0.26, 0.78]) {
    parts.push(
      Geometry.cylinder(0.017, 0.017, rodH, 6).translate(halfL + 0.012, height / 2, zOff),
    );
  }
  let builder = parts[0];
  for (let i = 1; i < parts.length; i++) builder = builder.merge(parts[i]);
  return builder.build({ cache });
}

/**
 * Create a realistic, interactive ISO shipping container asset with:
 * - True 3D trapezoidal corrugated steel walls & roof
 * - Beveled frame rails, corner posts, forklift pockets & 8 ISO corner castings
 * - Interior timber plank floor & interior corrugated walls
 * - Double rear hinged doors with rubber gaskets, 8 hinges & 4 cam-locking bars
 * - Multi-channel weathered PBR materials + wet clearcoat reflections
 * - Weathered side shipping logo & rear ISO weight/serial stencil decals
 * - 3-tier automatic LOD (LOD0 High / LOD1 Medium / LOD2 Low proxy)
 * - Auto box collider helper for @tide3d/engine physics
 */
export function createContainer(options = {}) {
  const {
    length = 12,
    width = 2.44,
    height = 2.59,
    color = '#245680',
    accentColor = '#e8a23b',
    rust = 0.35,
    wear = 0.55,
    scratches = 0.38,
    rustStreaks = 0.48,
    dust = 0.18,
    wetness = 0.65,
    logo = 'TIDE SHIPPING',
    serial = 'TIDU 482915',
    isoCode = length >= 10 ? '45G1' : '22G1',
    doors = 'interactive', // 'interactive' | 'closed' | 'open'
    collider = 'auto', // 'auto' | 'none'
    lod = 'auto', // 'auto' | 'high' | 'medium' | 'low'
    resolution = 256,
    seed = 42,
    cache = defaultForgeCache,
  } = options;

  if (!Number.isFinite(length) || length < 3 || length > 18)
    throw RangeError('Expected container length between 3 and 18 meters');
  if (!Number.isFinite(width) || width < 1.5 || width > 4)
    throw RangeError('Expected container width between 1.5 and 4 meters');
  if (!Number.isFinite(height) || height < 1.8 || height > 4)
    throw RangeError('Expected container height between 1.8 and 4 meters');

  const s = normalizeSeed(seed);
  const ownedReleases = [];
  const trackGeo = (geo) => {
    ownedReleases.push(() => Geometry.release(geo));
    return geo;
  };
  const trackMat = (mat) => {
    ownedReleases.push(() => Materials.release(mat));
    return mat;
  };
  const trackPart = (part) => {
    ownedReleases.push(() => part.userData?.forgePart?.dispose?.());
    return part;
  };

  // --- Shared procedural PBR materials ---
  const paintMat = trackMat(
    Materials.paintedSteel({
      color,
      paintThickness: 0.72,
      scratches,
      edgeWear: wear,
      rust,
      rustStreaks,
      dust,
      wetness,
      resolution,
      seed: s,
      repeat: [Math.max(1, Math.round(length / 4)), 1],
      cache,
    }),
  );

  // Slightly darker weathered structural frame material (shares resolution budget cleanly)
  const frameColor = new Color(color).multiplyScalar(0.84).getStyle();
  const frameMat = trackMat(
    Materials.paintedSteel({
      color: frameColor,
      paintThickness: 0.65,
      scratches: clamp01(scratches * 1.15),
      edgeWear: clamp01(wear * 1.2),
      rust: clamp01(rust * 1.15),
      rustStreaks: rustStreaks * 0.7,
      dust: clamp01(dust * 1.2),
      wetness,
      resolution: Math.min(resolution, 256),
      seed: s + 17,
      ribEdges: false,
      cache,
    }),
  );

  const hardwareMat = trackMat(
    Materials.galvanizedSteel({
      color: '#9aa4ae',
      wear: clamp01(wear * 0.8),
      rust: clamp01(rust * 0.65),
      wetness,
      resolution: Math.min(resolution, 256),
      seed: s + 31,
      cache,
    }),
  );

  const castingMat = trackMat(
    Materials.galvanizedSteel({
      color: '#57606a',
      wear: clamp01(wear * 1.1),
      rust: clamp01(rust * 1.1),
      wetness,
      resolution: Math.min(resolution, 128),
      seed: s + 43,
      cache,
    }),
  );

  const woodMat = trackMat(
    Materials.woodPlank({
      color: '#7c5d3f',
      wear: clamp01(0.35 + wear * 0.35),
      wetness: wetness * 0.25,
      planks: 8,
      resolution: Math.min(resolution, 256),
      seed: s + 59,
      repeat: [Math.max(2, Math.round(length / 2.2)), 1],
      cache,
    }),
  );

  const rubberMat = trackMat(
    Materials.rubber({
      color: '#171a1e',
      wear: 0.3,
      dust,
      resolution: 128,
      seed: s + 71,
      cache,
    }),
  );

  const sideDecalMat =
    logo || serial
      ? trackMat(
          Decals.sideStencil({
            logo,
            serial,
            isoCode,
            accentColor,
            wear: wear * 0.75,
            rust: rust * 0.5,
            seed: s + 83,
            cache,
          }),
        )
      : null;

  const doorDecalMat = serial
    ? trackMat(
        Decals.doorSpecs({
          serial,
          isoCode,
          wear: wear * 0.65,
          rust: rust * 0.45,
          seed: s + 97,
          cache,
        }),
      )
    : null;

  // --- Root hierarchy ---
  const root = new Group();
  root.name = `container:${serial || s}`;

  const lod0Group = new Group();
  lod0Group.name = 'lod0-high';
  const lod1Group = new Group();
  lod1Group.name = 'lod1-medium';
  const lod2Group = new Group();
  lod2Group.name = 'lod2-low';
  root.add(lod0Group, lod1Group, lod2Group);

  const railH = 0.165;
  const railT = 0.14;
  const postW = 0.165;
  const wallH = height - railH * 2;
  const innerL = length - postW * 2;
  const innerW = width - postW * 2;
  const halfL = length / 2;
  const halfW = width / 2;
  const midY = height / 2;

  // =========================================================================
  // LOD0 (HIGH): Full 3D corrugated steel, frame, corner castings, interior,
  //              articulated double doors, hinges, locking bars & decals.
  // =========================================================================
  const sideWallGeo = trackGeo(
    Geometry.panel(innerL, wallH, 0.026)
      .corrugate({ spacing: 0.24, depth: 0.036, ridgeRatio: 0.36, slopeRatio: 0.16, margin: 0.09, bothSides: true })
      .build({ cache }),
  );
  const sidePlusZ = new Mesh(sideWallGeo, paintMat);
  sidePlusZ.name = 'side-wall-right';
  sidePlusZ.position.set(0, midY, halfW - 0.056);
  sidePlusZ.castShadow = sidePlusZ.receiveShadow = true;

  const sideMinusZ = new Mesh(sideWallGeo, paintMat);
  sideMinusZ.name = 'side-wall-left';
  sideMinusZ.rotation.y = Math.PI;
  sideMinusZ.position.set(0, midY, -halfW + 0.056);
  sideMinusZ.castShadow = sideMinusZ.receiveShadow = true;

  const frontWallGeo = trackGeo(
    Geometry.panel(innerW, wallH, 0.026)
      .corrugate({ spacing: 0.22, depth: 0.032, margin: 0.08, bothSides: true })
      .rotateY(-Math.PI / 2)
      .build({ cache }),
  );
  const frontWall = new Mesh(frontWallGeo, paintMat);
  frontWall.name = 'front-bulkhead';
  frontWall.position.set(-halfL + 0.056, midY, 0);
  frontWall.castShadow = frontWall.receiveShadow = true;

  const roofGeo = trackGeo(
    Geometry.panel(innerL, innerW, 0.026)
      .corrugate({ spacing: 0.3, depth: 0.024, margin: 0.1, bothSides: true })
      .rotateX(-Math.PI / 2)
      .build({ cache }),
  );
  const roofMesh = new Mesh(roofGeo, paintMat);
  roofMesh.name = 'corrugated-roof';
  roofMesh.position.set(0, height - 0.048, 0);
  roofMesh.castShadow = roofMesh.receiveShadow = true;

  // Interior timber plank floor (visible when doors open!)
  const floorGeo = trackGeo(
    Geometry.box(length - 0.18, 0.045, width - 0.18)
      .translate(0, 0.125, 0)
      .build({ cache }),
  );
  const floorMesh = new Mesh(floorGeo, woodMat);
  floorMesh.name = 'interior-wood-floor';
  floorMesh.receiveShadow = true;

  // Structural perimeter frame (merged into one beveled mesh for crisp highlights & low draw calls)
  const frameParts = [
    // Top longitudinal rails
    Geometry.box(innerL, railH, railT).bevel(0.014).translate(0, height - railH / 2, halfW - railT / 2),
    Geometry.box(innerL, railH, railT).bevel(0.014).translate(0, height - railH / 2, -halfW + railT / 2),
    // Bottom longitudinal rails
    Geometry.box(innerL, railH, railT).bevel(0.014).translate(0, railH / 2, halfW - railT / 2),
    Geometry.box(innerL, railH, railT).bevel(0.014).translate(0, railH / 2, -halfW + railT / 2),
    // Front & rear top headers + bottom sills
    Geometry.box(railT, railH, innerW).bevel(0.014).translate(-halfL + railT / 2, height - railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.014).translate(-halfL + railT / 2, railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.014).translate(halfL - railT / 2, height - railH / 2, 0),
    Geometry.box(railT, railH, innerW).bevel(0.014).translate(halfL - railT / 2, railH / 2, 0),
    // 4 vertical corner posts
    Geometry.box(postW, wallH, postW).bevel(0.014).translate(-halfL + postW / 2, midY, -halfW + postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.014).translate(-halfL + postW / 2, midY, halfW - postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.014).translate(halfL - postW / 2, midY, -halfW + postW / 2),
    Geometry.box(postW, wallH, postW).bevel(0.014).translate(halfL - postW / 2, midY, halfW - postW / 2),
    // Under-chassis steel cross-members
    Geometry.box(length - 0.3, 0.06, width - 0.3).translate(0, 0.065, 0),
  ];
  let frameBuilder = frameParts[0];
  for (let i = 1; i < frameParts.length; i++) frameBuilder = frameBuilder.merge(frameParts[i]);
  const frameGeo = trackGeo(frameBuilder.boxProjectUV(2.2).build({ cache }));
  const frameMesh = new Mesh(frameGeo, frameMat);
  frameMesh.name = 'structural-frame';
  frameMesh.castShadow = frameMesh.receiveShadow = true;

  // Recessed forklift pockets along the bottom side rails
  const pocketSpacing = Math.min(2.05, length * 0.28);
  const pocketGeo = trackGeo(
    Geometry.box(0.36, 0.11, width + 0.012)
      .translate(-pocketSpacing / 2, 0.08, 0)
      .merge(Geometry.box(0.36, 0.11, width + 0.012).translate(pocketSpacing / 2, 0.08, 0))
      .build({ cache }),
  );
  const pocketsMesh = new Mesh(pocketGeo, rubberMat);
  pocketsMesh.name = 'forklift-pockets';

  lod0Group.add(sidePlusZ, sideMinusZ, frontWall, roofMesh, floorMesh, frameMesh, pocketsMesh);

  // 8 ISO Corner Castings
  const castingsGroup = new Group();
  castingsGroup.name = 'iso-corner-castings';
  const castW = 0.18,
    castH = 0.165,
    castD = 0.18;
  for (const sx of [-1, 1]) {
    for (const sy of [0, 1]) {
      for (const sz of [-1, 1]) {
        const cc = trackPart(
          Parts.cornerCasting({
            width: castW,
            height: castH,
            depth: castD,
            material: castingMat,
            recessMaterial: rubberMat,
            cache,
          }),
        );
        cc.position.set(
          sx * (halfL - castW / 2 + 0.005),
          sy === 0 ? castH / 2 : height - castH / 2,
          sz * (halfW - castD / 2 + 0.005),
        );
        castingsGroup.add(cc);
      }
    }
  }
  lod0Group.add(castingsGroup);

  // Side shipping decals (hover cleanly just above the outer corrugated rib crests)
  if (sideDecalMat) {
    const decalW = Math.min(length * 0.72, 7.6);
    const decalH = decalW * 0.25;
    const decalGeo = trackGeo(new PlaneGeometry(decalW, decalH));
    const ribCrestZ = halfW - 0.056 + 0.013 + 0.036 + 0.007;

    const decalRight = new Mesh(decalGeo, sideDecalMat);
    decalRight.name = 'decal-side-right';
    decalRight.position.set(-length * 0.04, midY + 0.08, ribCrestZ);

    const decalLeft = new Mesh(decalGeo, sideDecalMat);
    decalLeft.name = 'decal-side-left';
    decalLeft.rotation.y = Math.PI;
    decalLeft.position.set(length * 0.04, midY + 0.08, -ribCrestZ);

    lod0Group.add(decalRight, decalLeft);
  }

  // --- Articulated Rear Double Doors (+X end) ---
  const doorGap = 0.012;
  const doorW = (innerW - doorGap) / 2;
  const doorH = wallH - 0.02;
  const doorT = 0.055;

  const doorPanelGeo = trackGeo(
    Geometry.box(doorT, doorH, doorW)
      .bevel(0.012)
      // 4 horizontal pressed steel stiffening ribs on outer +X face
      .merge(Geometry.box(0.024, 0.14, doorW - 0.14).bevel(0.006).translate(doorT / 2 + 0.01, doorH * 0.34, 0))
      .merge(Geometry.box(0.024, 0.14, doorW - 0.14).bevel(0.006).translate(doorT / 2 + 0.01, doorH * 0.11, 0))
      .merge(Geometry.box(0.024, 0.14, doorW - 0.14).bevel(0.006).translate(doorT / 2 + 0.01, -doorH * 0.11, 0))
      .merge(Geometry.box(0.024, 0.14, doorW - 0.14).bevel(0.006).translate(doorT / 2 + 0.01, -doorH * 0.34, 0))
      .boxProjectUV(1.8)
      .build({ cache }),
  );

  // Perimeter rubber weather-sealing gasket around each door leaf
  const gT = 0.026;
  const gasketGeo = trackGeo(
    Geometry.box(doorT + 0.014, gT, doorW + 0.012).translate(0, doorH / 2 + gT / 2 - 0.005, 0)
      .merge(Geometry.box(doorT + 0.014, gT, doorW + 0.012).translate(0, -doorH / 2 - gT / 2 + 0.005, 0))
      .merge(Geometry.box(doorT + 0.014, doorH, gT).translate(0, 0, doorW / 2 + gT / 2 - 0.004))
      .merge(Geometry.box(doorT + 0.014, doorH, gT).translate(0, 0, -doorW / 2 - gT / 2 + 0.004))
      .build({ cache }),
  );

  const lockBars = [];
  function buildDoorLeaf(sideSign) {
    // sideSign = -1 for left door (pivoted at -innerW/2), +1 for right door (pivoted at +innerW/2)
    const pivot = new Group();
    pivot.name = sideSign < 0 ? 'door-left-pivot' : 'door-right-pivot';
    pivot.position.set(halfL - 0.04, midY, sideSign * (innerW / 2));

    const centerZ = -sideSign * (doorW / 2);
    const panel = new Mesh(doorPanelGeo, paintMat);
    panel.position.set(0, 0, centerZ);
    panel.castShadow = panel.receiveShadow = true;

    const gasket = new Mesh(gasketGeo, rubberMat);
    gasket.position.set(0, 0, centerZ);
    pivot.add(panel, gasket);

    // 4 heavy-duty hinges on the outer hinged edge
    for (const fy of [-0.41, -0.14, 0.14, 0.41]) {
      const hinge = trackPart(Parts.hinge({ size: 0.13, material: hardwareMat, cache }));
      hinge.position.set(doorT * 0.55, fy * doorH, -sideSign * 0.015);
      if (sideSign > 0) hinge.rotation.y = Math.PI;
      pivot.add(hinge);
    }

    // 2 vertical galvanized cam-lock bars per door
    for (const zFrac of [0.27, 0.72]) {
      const bar = trackPart(
        Parts.lockingBar({
          height: doorH + 0.06,
          material: hardwareMat,
          cache,
        }),
      );
      bar.position.set(doorT / 2 + 0.048, 0, -sideSign * (doorW * zFrac));
      if (sideSign > 0) bar.scale.z = -1;
      pivot.add(bar);
      lockBars.push(bar);
    }

    // Right door carries the ISO technical specs & caution stripe decal
    if (sideSign > 0 && doorDecalMat) {
      const specGeo = trackGeo(new PlaneGeometry(doorW * 0.66, doorW * 0.66));
      const specMesh = new Mesh(specGeo, doorDecalMat);
      specMesh.name = 'decal-door-specs';
      specMesh.rotation.y = Math.PI / 2;
      specMesh.position.set(doorT / 2 + 0.028, doorH * 0.24, centerZ);
      pivot.add(specMesh);
    }

    return pivot;
  }

  const leftDoor = buildDoorLeaf(-1);
  const rightDoor = buildDoorLeaf(1);
  lod0Group.add(leftDoor, rightDoor);

  // =========================================================================
  // LOD1 (MEDIUM): Merged corrugated hull + hardware, closed doors
  // =========================================================================
  const lod1HullGeo = trackGeo(
    buildInstancedContainerHullGeometry(length, width, height, { cache, detail: 'near' }),
  );
  const lod1HwGeo = trackGeo(buildInstancedHardwareGeometry(length, width, height, { cache }));
  const lod1Hull = new Mesh(lod1HullGeo, paintMat);
  const lod1Hw = new Mesh(lod1HwGeo, hardwareMat);
  lod1Hull.castShadow = lod1Hull.receiveShadow = true;
  lod1Group.add(lod1Hull, lod1Hw);

  // =========================================================================
  // LOD2 (LOW / FAR): Compact beveled box proxy with the same weathered PBR
  // =========================================================================
  const lod2Geo = trackGeo(
    buildInstancedContainerHullGeometry(length, width, height, { cache, detail: 'far' }),
  );
  const lod2Mesh = new Mesh(lod2Geo, paintMat);
  lod2Mesh.castShadow = lod2Mesh.receiveShadow = true;
  lod2Group.add(lod2Mesh);

  // --- Door mechanical animation state ---
  let leftAngle = 0;
  let rightAngle = 0;
  let targetLeft = 0;
  let targetRight = 0;
  let latchAngle = 0;

  const applyDoors = () => {
    // Left door (pivoted at -innerW/2, leaf extends +Z) swings OUTWARD toward +X with +Y rotation.
    // Right door (pivoted at +innerW/2, leaf extends -Z) swings OUTWARD toward +X with -Y rotation.
    leftDoor.rotation.y = leftAngle;
    rightDoor.rotation.y = -rightAngle;
    const openProgress = clamp01(Math.max(leftAngle, rightAngle) / 0.35);
    latchAngle = openProgress * 0.85;
    for (const bar of lockBars) {
      bar.userData.forgePart?.setLatchAngle?.(latchAngle);
    }
  };

  if (doors === 'open') {
    leftAngle = targetLeft = 1.95; // ~112 deg
    rightAngle = targetRight = 2.25; // ~129 deg
    applyDoors();
  }

  // --- LOD state ---
  let activeLod = lod === 'low' ? 2 : lod === 'medium' ? 1 : 0;
  const applyLod = (tier) => {
    activeLod = tier === 2 ? 2 : tier === 1 ? 1 : 0;
    lod0Group.visible = activeLod === 0;
    lod1Group.visible = activeLod === 1;
    lod2Group.visible = activeLod === 2;
  };
  applyLod(activeLod);

  const countGroupTriangles = (grp) => {
    let tris = 0;
    grp.traverse((n) => {
      if (n.isMesh && n.geometry) tris += Geometry.triangleCount(n.geometry);
    });
    return tris;
  };

  const lodTriangles = [
    countGroupTriangles(lod0Group),
    countGroupTriangles(lod1Group),
    countGroupTriangles(lod2Group),
  ];

  const uniqueTextures = new Set();
  for (const m of [paintMat, frameMat, hardwareMat, castingMat, woodMat, rubberMat, sideDecalMat, doorDecalMat]) {
    for (const t of m?.userData?.forge?.textures ?? []) uniqueTextures.add(t);
  }
  let textureBytes = 0;
  for (const t of uniqueTextures) textureBytes += t.image?.data?.byteLength ?? 0;

  const colliderSpec =
    collider === 'none'
      ? null
      : Object.freeze({
          type: 'static',
          collider: 'box',
          size: Object.freeze([length, height, width]),
          centerOffset: Object.freeze([0, height / 2, 0]),
        });

  let disposed = false;
  const worldPos = new Vector3();
  const camPos = new Vector3();
  let attachedBody = null;

  const asset = {
    root,
    kind: 'container',
    dimensions: Object.freeze({ length, width, height }),
    collider: colliderSpec,
    doors: Object.freeze({ left: leftDoor, right: rightDoor }),
    materials: Object.freeze({
      paint: paintMat,
      frame: frameMat,
      hardware: hardwareMat,
      casting: castingMat,
      wood: woodMat,
      rubber: rubberMat,
      sideDecal: sideDecalMat,
      doorDecal: doorDecalMat,
    }),
    get lod() {
      return activeLod;
    },
    get doorsOpen() {
      return Math.max(targetLeft, targetRight) > 0.05;
    },
    get doorAngles() {
      return [leftAngle, rightAngle];
    },
    get disposed() {
      return disposed;
    },
    setLod(tier) {
      applyLod(tier);
      return asset;
    },
    updateLod(camera, { mediumDistance = 32, lowDistance = 75, hysteresis = 4 } = {}) {
      if (!camera?.isCamera) throw TypeError('Expected a Camera for updateLod');
      root.getWorldPosition(worldPos);
      camera.getWorldPosition(camPos);
      const dist = worldPos.distanceTo(camPos);
      if (activeLod === 0) {
        if (dist > lowDistance) applyLod(2);
        else if (dist > mediumDistance) applyLod(1);
      } else if (activeLod === 1) {
        if (dist > lowDistance) applyLod(2);
        else if (dist < mediumDistance - hysteresis) applyLod(0);
      } else {
        if (dist < mediumDistance - hysteresis) applyLod(0);
        else if (dist < lowDistance - hysteresis) applyLod(1);
      }
      return activeLod;
    },
    openDoors(leftRad = 1.95, rightRad = 2.25) {
      if (doors === 'closed') return asset;
      targetLeft = Math.max(0, Math.min(4.2, leftRad));
      targetRight = Math.max(0, Math.min(4.2, rightRad));
      return asset;
    },
    closeDoors() {
      targetLeft = 0;
      targetRight = 0;
      return asset;
    },
    toggleDoors() {
      return asset.doorsOpen ? asset.closeDoors() : asset.openDoors();
    },
    setDoorAngle(leftRad, rightRad = leftRad) {
      leftAngle = targetLeft = Math.max(0, Math.min(4.2, leftRad));
      rightAngle = targetRight = Math.max(0, Math.min(4.2, rightRad));
      applyDoors();
      return asset;
    },
    update(dt = 1 / 60) {
      if (disposed) return false;
      const step = Math.max(0, Math.min(0.2, dt));
      const dl = Math.abs(targetLeft - leftAngle);
      const dr = Math.abs(targetRight - rightAngle);
      if (dl < 1e-4 && dr < 1e-4) {
        if (dl > 0 || dr > 0) {
          leftAngle = targetLeft;
          rightAngle = targetRight;
          applyDoors();
        }
        return false;
      }
      const rate = 1 - Math.exp(-5.5 * step);
      leftAngle = lerpAngle(leftAngle, targetLeft, rate);
      rightAngle = lerpAngle(rightAngle, targetRight, rate);
      applyDoors();
      return true;
    },
    attachPhysics(owner, physicsOptions = {}) {
      if (!colliderSpec) return null;
      const physics = owner?.physics ?? owner;
      if (typeof physics?.attach !== 'function')
        throw TypeError('Expected a Game/Level with physics or a GamePhysics service');
      const proxy = new Group();
      proxy.name = 'container-collider-proxy';
      proxy.position.set(0, height / 2, 0);
      root.add(proxy);
      root.updateMatrixWorld(true);
      attachedBody = physics.attach(proxy, {
        type: 'static',
        collider: 'box',
        size: [length, height, width],
        ...physicsOptions,
      });
      return attachedBody;
    },
    stats: Object.freeze({
      lodTriangles,
      get activeTriangles() {
        return lodTriangles[activeLod];
      },
      textureCount: uniqueTextures.size,
      textureBytes,
    }),
    bakeRecipe: Object.freeze({
      kind: 'container',
      version: 1,
      params: {
        length,
        width,
        height,
        color,
        accentColor,
        rust,
        wear,
        scratches,
        rustStreaks,
        dust,
        wetness,
        logo,
        serial,
        isoCode,
        doors,
        resolution,
        seed: s,
      },
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      attachedBody?.destroy?.();
      attachedBody = null;
      root.removeFromParent();
      for (let i = ownedReleases.length - 1; i >= 0; i--) {
        try {
          ownedReleases[i]();
        } catch {
          // Continue releasing remaining leases
        }
      }
      ownedReleases.length = 0;
    },
  };

  return asset;
}

/**
 * Create a scalable, memory-bounded shipping container yard supporting 1,000+ containers
 * sharing a bounded cached PBR material palette, instanced corrugated geometry, shared
 * hardware batch, shared DecalAtlas, LOD switching, and optional interactive hero containers.
 */
export function createContainerYard(options = {}) {
  const {
    count = 120,
    seed = 2026,
    length = 12,
    width = 2.44,
    height = 2.59,
    maxStack = 3,
    rowsPerBay = 5,
    aisleX = 4.2,
    aisleZ = 0.55,
    blockGapZ = 4.8,
    palette = DEFAULT_YARD_PALETTE,
    rust = 0.34,
    wear = 0.52,
    wetness = 0.5,
    resolution = 256,
    decals = true,
    interactiveCount = 0,
    lod = 'near', // 'near' | 'far'
    cache = defaultForgeCache,
  } = options;

  if (!Number.isInteger(count) || count < 1 || count > 20000)
    throw RangeError('Expected container yard count in [1, 20000]');
  if (!Number.isInteger(maxStack) || maxStack < 1 || maxStack > 8)
    throw RangeError('Expected maxStack in [1, 8]');

  const rng = createRng(seed);
  const root = new Group();
  root.name = `container-yard:${count}`;

  const releases = [];
  const trackGeo = (geo) => {
    releases.push(() => Geometry.release(geo));
    return geo;
  };
  const trackMat = (mat) => {
    releases.push(() => Materials.release(mat));
    return mat;
  };

  // Bounded cached material palette: even 1,000+ containers only allocate palette.length materials!
  const paletteMaterials = palette.map((hex, i) =>
    trackMat(
      Materials.paintedSteel({
        color: hex,
        paintThickness: 0.72,
        scratches: clamp01(wear * 0.65),
        edgeWear: wear,
        rust: clamp01(rust * (0.75 + (i % 3) * 0.25)),
        rustStreaks: clamp01(rust * 1.15),
        dust: 0.2,
        wetness,
        resolution,
        seed: normalizeSeed(seed) + i * 97,
        repeat: [Math.max(1, Math.round(length / 4)), 1],
        cache,
      }),
    ),
  );

  const hardwareMat = trackMat(
    Materials.galvanizedSteel({
      color: '#8f9aa4',
      wear: 0.45,
      rust: rust * 0.6,
      wetness,
      resolution: Math.min(resolution, 128),
      seed: normalizeSeed(seed) + 503,
      cache,
    }),
  );

  const nearHullGeo = trackGeo(
    buildInstancedContainerHullGeometry(length, width, height, { cache, detail: 'near' }),
  );
  const farHullGeo = trackGeo(
    buildInstancedContainerHullGeometry(length, width, height, { cache, detail: 'far' }),
  );
  const hwGeo = trackGeo(buildInstancedHardwareGeometry(length, width, height, { cache }));

  // Generate deterministic maritime terminal bay/row/stack layout
  const pitchX = length + aisleX;
  const pitchZ = width + aisleZ;
  const placements = [];
  const totalSlotsNeeded = Math.ceil(count / Math.max(1, maxStack * 0.72));
  const bays = Math.max(2, Math.ceil(Math.sqrt(totalSlotsNeeded / rowsPerBay) * 1.35));

  let placed = 0;
  let slotIdx = 0;
  while (placed < count) {
    const bay = slotIdx % bays;
    const rowGlobal = Math.floor(slotIdx / bays);
    const block = Math.floor(rowGlobal / rowsPerBay);
    const rowInBlock = rowGlobal % rowsPerBay;

    // Realistic harbor stacking profile (higher in middle of blocks, occasional gaps)
    const stackRoll = rng();
    const stack = Math.min(
      count - placed,
      stackRoll < 0.22 ? 1 : stackRoll < 0.58 ? Math.min(2, maxStack) : maxStack,
    );
    const x = (bay - (bays - 1) / 2) * pitchX + (rng() - 0.5) * 0.14;
    const z =
      (rowInBlock + block * rowsPerBay) * pitchZ +
      block * blockGapZ;

    for (let tier = 0; tier < stack && placed < count; tier++) {
      const paletteIndex = Math.floor(rng() * palette.length);
      const line = DEFAULT_YARD_LINES[paletteIndex % DEFAULT_YARD_LINES.length];
      const serialNum = String(100000 + Math.floor(rng() * 899999));
      const yaw = rng.chance(0.5) ? 0 : Math.PI;
      const jitterX = (rng() - 0.5) * 0.06;
      const jitterZ = (rng() - 0.5) * 0.04;
      placements.push({
        index: placed,
        bay,
        row: rowGlobal,
        tier,
        position: [x + jitterX, tier * height, z + jitterZ],
        rotationY: yaw,
        paletteIndex,
        color: palette[paletteIndex],
        logo: line.logo,
        serial: `${line.prefix} ${serialNum}`,
        tint: 0.9 + rng() * 0.18,
        interactive: false,
      });
      placed++;
    }
    slotIdx++;
  }

  // Center yard around Z = 0
  let minZ = Infinity,
    maxZ = -Infinity;
  for (const p of placements) {
    if (p.position[2] < minZ) minZ = p.position[2];
    if (p.position[2] > maxZ) maxZ = p.position[2];
  }
  const centerZ = (minZ + maxZ) / 2;
  for (const p of placements) p.position[2] -= centerZ;

  // Optionally promote ground-level front containers to full interactive Assets.container instances
  const interactive = [];
  const interactiveSet = new Set();
  if (interactiveCount > 0) {
    const candidates = placements.filter((p) => p.tier === 0);
    candidates.sort((a, b) => a.position[2] - b.position[2] || Math.abs(a.position[0]) - Math.abs(b.position[0]));
    for (let i = 0; i < Math.min(interactiveCount, candidates.length); i++) {
      const p = candidates[i];
      p.interactive = true;
      interactiveSet.add(p.index);
      const hero = createContainer({
        length,
        width,
        height,
        color: p.color,
        logo: p.logo,
        serial: p.serial,
        rust,
        wear,
        wetness,
        doors: 'interactive',
        resolution,
        seed: normalizeSeed(seed) + p.index * 13,
        cache,
      });
      hero.root.position.set(p.position[0], p.position[1], p.position[2]);
      hero.root.rotation.y = p.rotationY;
      root.add(hero.root);
      interactive.push(hero);
    }
  }

  // Group remaining containers into palette buckets -> 1 InstancedMesh per palette material!
  const buckets = palette.map(() => []);
  const instancedPlacements = [];
  for (const p of placements) {
    if (interactiveSet.has(p.index)) continue;
    buckets[p.paletteIndex].push(p);
    instancedPlacements.push(p);
  }

  const hullBatches = [];
  const mat4 = new Matrix4();
  const rotMat = new Matrix4();
  const c = new Color();

  for (let b = 0; b < buckets.length; b++) {
    const items = buckets[b];
    if (!items.length) continue;
    const mesh = new InstancedMesh(
      lod === 'far' ? farHullGeo : nearHullGeo,
      paletteMaterials[b],
      items.length,
    );
    mesh.name = `yard-hulls-${b}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(items.length * 3), 3);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      rotMat.makeRotationY(item.rotationY);
      mat4.copy(rotMat).setPosition(item.position[0], item.position[1], item.position[2]);
      mesh.setMatrixAt(i, mat4);
      // Subtle per-instance tonal aging around white so authentic rust/paint hues stay vibrant
      c.setRGB(item.tint, item.tint, item.tint);
      mesh.setColorAt(i, c);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    root.add(mesh);
    hullBatches.push(mesh);
  }

  // One shared InstancedMesh for all galvanized corner castings & rear locking rods
  let hardwareBatch = null;
  if (instancedPlacements.length) {
    hardwareBatch = new InstancedMesh(hwGeo, hardwareMat, instancedPlacements.length);
    hardwareBatch.name = 'yard-hardware';
    hardwareBatch.castShadow = false;
    hardwareBatch.receiveShadow = true;
    for (let i = 0; i < instancedPlacements.length; i++) {
      const item = instancedPlacements[i];
      rotMat.makeRotationY(item.rotationY);
      mat4.copy(rotMat).setPosition(item.position[0], item.position[1], item.position[2]);
      hardwareBatch.setMatrixAt(i, mat4);
    }
    hardwareBatch.instanceMatrix.needsUpdate = true;
    hardwareBatch.visible = lod !== 'far';
    root.add(hardwareBatch);
  }

  // One shared DecalAtlas across all instanced containers (optional)
  let decalAtlas = null;
  const decalBatches = [];
  if (decals && instancedPlacements.length) {
    decalAtlas = new DecalAtlas({
      entries: DEFAULT_YARD_LINES.map((line, idx) => ({
        logo: line.logo,
        serial: `${line.prefix} ${480000 + idx * 1117}`,
        isoCode: length >= 10 ? '45G1' : '22G1',
        accentColor: line.accentColor,
      })),
      tileWidth: 256,
      tileHeight: 64,
      columns: 2,
      wear: wear * 0.75,
      rust: rust * 0.4,
      seed: normalizeSeed(seed) + 911,
    });

    const decalW = Math.min(length * 0.66, 7.2);
    const decalH = decalW * 0.25;
    const ribCrestZ = width / 2 - 0.055 + 0.015 + 0.038 + 0.008;

    for (let b = 0; b < buckets.length; b++) {
      const items = buckets[b];
      if (!items.length) continue;
      const [u0, v0, u1, v1] = decalAtlas.uvRect(b);
      const plane = new PlaneGeometry(decalW, decalH);
      const uv = plane.attributes.uv;
      for (let k = 0; k < uv.count; k++) {
        uv.setXY(k, u0 + uv.getX(k) * (u1 - u0), v0 + uv.getY(k) * (v1 - v0));
      }
      uv.needsUpdate = true;
      // Both sides of the container combined into one 2-quad decal geometry
      const rightSide = plane.clone().translate(0, height / 2 + 0.06, ribCrestZ);
      const leftSide = plane.clone().rotateY(Math.PI).translate(0, height / 2 + 0.06, -ribCrestZ);
      plane.dispose();
      const mergedDecalGeo = Geometry.merge([rightSide, leftSide]);
      rightSide.dispose();
      leftSide.dispose();
      releases.push(() => mergedDecalGeo.dispose());

      const batch = new InstancedMesh(mergedDecalGeo, decalAtlas.material, items.length);
      batch.name = `yard-decals-${b}`;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        rotMat.makeRotationY(item.rotationY);
        mat4.copy(rotMat).setPosition(item.position[0], item.position[1], item.position[2]);
        batch.setMatrixAt(i, mat4);
      }
      batch.instanceMatrix.needsUpdate = true;
      batch.visible = lod !== 'far';
      root.add(batch);
      decalBatches.push(batch);
    }
  }

  let activeLod = lod === 'far' ? 'far' : 'near';
  const setLod = (tier) => {
    activeLod = tier === 'far' ? 'far' : 'near';
    const nextGeo = activeLod === 'far' ? farHullGeo : nearHullGeo;
    for (const batch of hullBatches) batch.geometry = nextGeo;
    if (hardwareBatch) hardwareBatch.visible = activeLod === 'near';
    for (const d of decalBatches) d.visible = activeLod === 'near';
    for (const hero of interactive) hero.setLod(activeLod === 'far' ? 2 : 0);
  };

  // Compute true unique texture memory footprint vs naive unshared 1024x1024 x 4 maps per container
  const uniqueTextures = new Set();
  for (const m of [...paletteMaterials, hardwareMat]) {
    for (const t of m.userData?.forge?.textures ?? []) uniqueTextures.add(t);
  }
  if (decalAtlas) uniqueTextures.add(decalAtlas.texture);
  let totalTextureBytes = 0;
  for (const t of uniqueTextures) totalTextureBytes += t.image?.data?.byteLength ?? 0;
  const naiveTextureBytes = count * 4 * 1024 * 1024 * 4; // 4 RGBA8 1024x1024 maps per container

  const nearTriangles =
    instancedPlacements.length *
      (Geometry.triangleCount(nearHullGeo) + Geometry.triangleCount(hwGeo) + (decals ? 4 : 0)) +
    interactive.reduce((acc, h) => acc + h.stats.lodTriangles[0], 0);
  const farTriangles =
    instancedPlacements.length * Geometry.triangleCount(farHullGeo) +
    interactive.reduce((acc, h) => acc + h.stats.lodTriangles[2], 0);

  let disposed = false;

  return {
    root,
    kind: 'containerYard',
    count,
    interactive,
    instances: placements,
    get lod() {
      return activeLod;
    },
    get disposed() {
      return disposed;
    },
    setLod,
    update(dt = 1 / 60) {
      let moved = false;
      for (const hero of interactive) {
        if (hero.update(dt)) moved = true;
      }
      return moved;
    },
    stats: Object.freeze({
      count,
      instancedCount: instancedPlacements.length,
      interactiveCount: interactive.length,
      paletteVariants: palette.length,
      drawBatches: hullBatches.length + (hardwareBatch ? 1 : 0) + decalBatches.length,
      uniqueTextures: uniqueTextures.size,
      totalTextureBytes,
      naiveTextureBytes,
      memorySavingsRatio: totalTextureBytes > 0 ? naiveTextureBytes / totalTextureBytes : 1,
      nearTriangles,
      farTriangles,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      for (const hero of interactive) hero.dispose();
      for (const b of hullBatches) b.dispose();
      hardwareBatch?.dispose();
      for (const d of decalBatches) d.dispose();
      decalAtlas?.dispose();
      for (let i = releases.length - 1; i >= 0; i--) {
        try {
          releases[i]();
        } catch {
          // Continue cleanup
        }
      }
      releases.length = 0;
    },
  };
}

export const Assets = Object.freeze({
  container: createContainer,
  containerYard: createContainerYard,
});
