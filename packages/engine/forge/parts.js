// L2 Reusable Industrial Mechanical & Structural Parts.
// Composed from L1 Geometry + Materials; returns standard @tide3d/three objects.
import { Group, Mesh } from '@tide3d/three';
import { defaultForgeCache } from './cache.js';
import { Geometry } from './geometry.js';
import { Materials } from './materials.js';

function iBeamProfile(width, height, flange, web) {
  const hw = width / 2;
  const hh = height / 2;
  const hweb = web / 2;
  const iy = hh - flange;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, -iy],
    [hweb, -iy],
    [hweb, iy],
    [hw, iy],
    [hw, hh],
    [-hw, hh],
    [-hw, iy],
    [-hweb, iy],
    [-hweb, -iy],
    [-hw, -iy],
  ];
}

function cChannelProfile(width, height, flange, web) {
  const hw = width / 2;
  const hh = height / 2;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, -hh + flange],
    [-hw + web, -hh + flange],
    [-hw + web, hh - flange],
    [hw, hh - flange],
    [hw, hh],
    [-hw, hh],
  ];
}

export const Parts = Object.freeze({
  steelBeam({
    length = 6,
    width = 0.2,
    height = 0.24,
    flangeThickness = 0.022,
    webThickness = 0.016,
    profile = 'I',
    material = null,
    cache = defaultForgeCache,
    seed = 2101,
  } = {}) {
    const pts =
      profile === 'C'
        ? cChannelProfile(width, height, flangeThickness, webThickness)
        : iBeamProfile(
            profile === 'H' ? height : width,
            height,
            flangeThickness,
            webThickness,
          );
    const geo = Geometry.extrudeProfile(pts, length)
      .rotateY(Math.PI / 2)
      .boxProjectUV(1.2)
      .build({ cache });
    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({ wear: 0.45, rust: 0.2, resolution: 128, seed, cache });
    const mesh = new Mesh(geo, mat);
    mesh.name = 'steel-beam';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.forgePart = {
      kind: 'steelBeam',
      dispose() {
        Geometry.release(geo);
        if (ownedMat) Materials.release(mat);
      },
    };
    return mesh;
  },

  bolt({
    diameter = 0.024,
    length = 0.04,
    material = null,
    cache = defaultForgeCache,
    seed = 2102,
  } = {}) {
    const r = diameter / 2;
    const headR = diameter * 0.88;
    const headH = diameter * 0.65;
    const washerR = diameter * 1.15;
    const washerH = diameter * 0.16;
    const geo = Geometry.cylinder(headR, headR, headH, 6)
      .translate(0, headH / 2 + washerH, 0)
      .merge(Geometry.cylinder(washerR, washerR, washerH, 12).translate(0, washerH / 2, 0))
      .merge(Geometry.cylinder(r, r, length, 8).translate(0, -length / 2, 0))
      .build({ cache });
    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({ wear: 0.3, rust: 0.18, resolution: 128, seed, cache });
    const mesh = new Mesh(geo, mat);
    mesh.name = 'bolt';
    mesh.userData.forgePart = {
      kind: 'bolt',
      dispose() {
        Geometry.release(geo);
        if (ownedMat) Materials.release(mat);
      },
    };
    return mesh;
  },

  pipe({
    radius = 0.12,
    length = 4,
    flanges = true,
    radialSegments = 16,
    material = null,
    cache = defaultForgeCache,
    seed = 2103,
  } = {}) {
    let builder = Geometry.cylinder(radius, radius, length, radialSegments).rotateZ(Math.PI / 2);
    if (flanges) {
      const fR = radius * 1.38;
      const fT = Math.min(0.04, length * 0.05);
      builder = builder
        .merge(
          Geometry.cylinder(fR, fR, fT, radialSegments)
            .rotateZ(Math.PI / 2)
            .translate(-length / 2 + fT / 2, 0, 0),
        )
        .merge(
          Geometry.cylinder(fR, fR, fT, radialSegments)
            .rotateZ(Math.PI / 2)
            .translate(length / 2 - fT / 2, 0, 0),
        );
    }
    const geo = builder.build({ cache });
    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({ wear: 0.35, rust: 0.2, resolution: 128, seed, cache });
    const mesh = new Mesh(geo, mat);
    mesh.name = 'pipe';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.forgePart = {
      kind: 'pipe',
      dispose() {
        Geometry.release(geo);
        if (ownedMat) Materials.release(mat);
      },
    };
    return mesh;
  },

  // ISO 1161 shipping container corner casting with beveled cast body & dark twistlock recesses.
  cornerCasting({
    width = 0.178,
    height = 0.162,
    depth = 0.178,
    material = null,
    recessMaterial = null,
    cache = defaultForgeCache,
    seed = 2104,
  } = {}) {
    const group = new Group();
    group.name = 'corner-casting';
    const bodyGeo = Geometry.box(width, height, depth).bevel(0.014).boxProjectUV(0.4).build({ cache });
    const recessGeo = Geometry.box(width * 0.56, height * 0.36, depth + 0.008)
      .merge(Geometry.box(width + 0.008, height * 0.36, depth * 0.52))
      .merge(Geometry.box(width * 0.42, height + 0.008, depth * 0.62))
      .build({ cache });

    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({
        color: '#5b636b',
        wear: 0.65,
        rust: 0.32,
        resolution: 128,
        seed,
        cache,
      });
    const ownedRecess = !recessMaterial;
    const darkMat =
      recessMaterial ?? Materials.rubber({ color: '#111418', wear: 0.2, resolution: 64, seed, cache });

    const body = new Mesh(bodyGeo, mat);
    body.castShadow = true;
    body.receiveShadow = true;
    const recess = new Mesh(recessGeo, darkMat);
    group.add(body, recess);
    group.userData.forgePart = {
      kind: 'cornerCasting',
      dispose() {
        Geometry.release(bodyGeo);
        Geometry.release(recessGeo);
        if (ownedMat) Materials.release(mat);
        if (ownedRecess) Materials.release(darkMat);
      },
    };
    return group;
  },

  hinge({
    size = 0.14,
    pinRadius = 0.014,
    material = null,
    cache = defaultForgeCache,
    seed = 2105,
  } = {}) {
    const barrelH = size * 0.68;
    const strapL = size * 1.45;
    const strapH = size * 0.42;
    const strapT = size * 0.16;
    const geo = Geometry.cylinder(pinRadius * 1.45, pinRadius * 1.45, barrelH, 10)
      .merge(Geometry.cylinder(pinRadius * 0.8, pinRadius * 0.8, barrelH * 1.25, 8))
      .merge(
        Geometry.box(strapT, strapH, strapL)
          .bevel(0.004)
          .translate(0, 0, strapL * 0.48),
      )
      .merge(
        Geometry.box(strapT * 1.35, strapH * 1.1, size * 0.42)
          .bevel(0.004)
          .translate(-strapT * 0.6, 0, 0),
      )
      .build({ cache });
    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({ wear: 0.45, rust: 0.25, resolution: 128, seed, cache });
    const mesh = new Mesh(geo, mat);
    mesh.name = 'hinge';
    mesh.castShadow = true;
    mesh.userData.forgePart = {
      kind: 'hinge',
      dispose() {
        Geometry.release(geo);
        if (ownedMat) Materials.release(mat);
      },
    };
    return mesh;
  },

  // Shipping container vertical cam-lock rod with keepers, guide brackets & articulated handle.
  lockingBar({
    height = 2.26,
    rodRadius = 0.018,
    handleLength = 0.34,
    material = null,
    cache = defaultForgeCache,
    seed = 2106,
  } = {}) {
    const group = new Group();
    group.name = 'locking-bar';

    const rodGeo = Geometry.cylinder(rodRadius, rodRadius, height, 10)
      // Top and bottom locking cams
      .merge(
        Geometry.box(rodRadius * 3.4, 0.065, rodRadius * 2.8)
          .bevel(0.004)
          .translate(0, height / 2 - 0.04, 0),
      )
      .merge(
        Geometry.box(rodRadius * 3.4, 0.065, rodRadius * 2.8)
          .bevel(0.004)
          .translate(0, -height / 2 + 0.04, 0),
      )
      // 4 guide brackets welded to the door face
      .merge(Geometry.box(0.055, 0.065, 0.07).bevel(0.004).translate(-0.015, height * 0.36, 0))
      .merge(Geometry.box(0.055, 0.065, 0.07).bevel(0.004).translate(-0.015, height * 0.08, 0))
      .merge(Geometry.box(0.055, 0.065, 0.07).bevel(0.004).translate(-0.015, -height * 0.18, 0))
      .merge(Geometry.box(0.055, 0.065, 0.07).bevel(0.004).translate(-0.015, -height * 0.38, 0))
      .build({ cache });

    const handleGeo = Geometry.box(0.024, 0.036, handleLength)
      .bevel(0.005)
      .translate(0.022, 0, handleLength * 0.48)
      .merge(
        Geometry.cylinder(0.014, 0.014, 0.06, 8)
          .rotateZ(Math.PI / 2)
          .translate(0.022, 0, handleLength * 0.92),
      )
      .build({ cache });

    const ownedMat = !material;
    const mat =
      material ??
      Materials.galvanizedSteel({ wear: 0.38, rust: 0.18, resolution: 128, seed, cache });

    const rodMesh = new Mesh(rodGeo, mat);
    rodMesh.castShadow = true;
    const handlePivot = new Group();
    handlePivot.name = 'lock-handle-pivot';
    handlePivot.position.set(0, -height * 0.12, 0);
    const handleMesh = new Mesh(handleGeo, mat);
    handleMesh.castShadow = true;
    handlePivot.add(handleMesh);
    group.add(rodMesh, handlePivot);

    group.userData.forgePart = {
      kind: 'lockingBar',
      handlePivot,
      setLatchAngle(radians) {
        handlePivot.rotation.y = radians;
      },
      dispose() {
        Geometry.release(rodGeo);
        Geometry.release(handleGeo);
        if (ownedMat) Materials.release(mat);
      },
    };
    return group;
  },

  hydraulicCylinder({
    radius = 0.065,
    stroke = 1.4,
    extension = 0.35,
    material = null,
    rodMaterial = null,
    cache = defaultForgeCache,
    seed = 2107,
  } = {}) {
    const group = new Group();
    group.name = 'hydraulic-cylinder';
    const barrelLen = stroke * 1.15;
    const barrelGeo = Geometry.cylinder(radius, radius, barrelLen, 16)
      .translate(0, barrelLen / 2, 0)
      .merge(Geometry.cylinder(radius * 1.18, radius * 1.18, 0.08, 16).translate(0, barrelLen, 0))
      .build({ cache });
    const rodGeo = Geometry.cylinder(radius * 0.54, radius * 0.54, stroke, 14)
      .translate(0, stroke / 2, 0)
      .build({ cache });

    const ownedMat = !material;
    const mat =
      material ??
      Materials.paintedSteel({
        color: '#c98824',
        rust: 0.18,
        edgeWear: 0.45,
        wetness: 0.2,
        resolution: 128,
        seed,
        cache,
      });
    const ownedRod = !rodMaterial;
    const chrome =
      rodMaterial ??
      Materials.galvanizedSteel({
        color: '#d4dce3',
        wear: 0.1,
        rust: 0.0,
        wetness: 0.1,
        resolution: 128,
        seed: seed + 1,
        cache,
      });

    const barrel = new Mesh(barrelGeo, mat);
    const piston = new Mesh(rodGeo, chrome);
    barrel.castShadow = piston.castShadow = true;
    group.add(barrel, piston);

    const setExtension = (t) => {
      const clamped = Math.max(0, Math.min(1, t));
      piston.position.y = barrelLen * 0.15 + clamped * stroke;
    };
    setExtension(extension);

    group.userData.forgePart = {
      kind: 'hydraulicCylinder',
      setExtension,
      dispose() {
        Geometry.release(barrelGeo);
        Geometry.release(rodGeo);
        if (ownedMat) Materials.release(mat);
        if (ownedRod) Materials.release(chrome);
      },
    };
    return group;
  },
});
