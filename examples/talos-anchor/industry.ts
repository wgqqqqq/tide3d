import * as T from '@tide3d/three';
import { UNIT_BOX } from './batch';
import type { Palette } from './materials';

export interface IndustryAnimation {
  update(time: number): void;
}

function addBox(
  parent: T.Object3D,
  w: number,
  h: number,
  d: number,
  mat: T.Material,
  x: number,
  y: number,
  z: number,
  cast = true,
) {
  const m = new T.Mesh(UNIT_BOX, mat);
  m.position.set(x, y, z);
  m.scale.set(w, h, d);
  m.castShadow = cast;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

// High-voltage relay pylons, catenary conduits with traveling energy pulses,
// AIC ore refineries with spinning exhaust turbines, elevated conveyor bridge
// carrying Originium canisters, and orbiting tactical patrol drones.
export function buildIndustry(
  scene: T.Scene,
  staticStage: T.Group,
  p: Palette,
): IndustryAnimation {
  const root = new T.Group();
  scene.add(root);

  const coreAnchor = new T.Vector3(-1.5, 11.4, -2.0);
  const pulseSpecs: { curve: T.QuadraticBezierCurve3; phase: number; speed: number }[] = [];

  // Four high-voltage AIC Relay Pylons framing the wet landing apron cleanly.
  const pylonCoords: [number, number, number][] = [
    [-12.2, 0, -10.4],
    [10.8, 0, -10.6],
    [12.2, 0, 6.2],
    [-13.4, 0, 2.2],
  ];

  const poleGeo = new T.CylinderGeometry(0.18, 0.34, 8.2, 8);
  const insulatorGeo = new T.CylinderGeometry(0.42, 0.42, 0.14, 10);
  const emitterGeo = new T.OctahedronGeometry(0.38, 0);
  const haloGeo = new T.PlaneGeometry(2.3, 2.3);
  const pulseGeo = new T.SphereGeometry(0.14, 8, 6);

  pylonCoords.forEach(([px, py, pz], idx) => {
    const pylon = new T.Group();
    pylon.position.set(px, py, pz);
    pylon.lookAt(coreAnchor.x, 0, coreAnchor.z);
    staticStage.add(pylon);

    addBox(pylon, 1.9, 0.45, 1.9, p.gunmetal, 0, 0.22, 0);
    addBox(pylon, 1.96, 0.22, 1.96, p.hazard, 0, 0.54, 0);
    addBox(pylon, 1.1, 1.15, 1.1, p.armorWhite, 0, 1.2, 0);
    addBox(pylon, 0.24, 0.9, 1.16, p.yellow, 0, 1.2, 0);

    const mast = new T.Mesh(poleGeo, p.gunmetal);
    mast.position.y = 5.4;
    mast.castShadow = true;
    mast.receiveShadow = true;
    pylon.add(mast);

    // Crossbar & insulator stack near top.
    addBox(pylon, 2.3, 0.24, 0.26, p.armorWhite, 0, 8.4, 0);
    addBox(pylon, 0.42, 0.32, 0.34, p.yellow, -1.05, 8.4, 0);
    addBox(pylon, 0.42, 0.32, 0.34, p.yellow, 1.05, 8.4, 0);
    for (let k = 0; k < 3; k++) {
      const ins = new T.Mesh(insulatorGeo, p.armorSlate);
      ins.position.y = 7.2 + k * 0.45;
      ins.castShadow = true;
      pylon.add(ins);
    }

    const emitter = new T.Mesh(emitterGeo, p.protocolCyan);
    emitter.position.y = 9.85;
    pylon.add(emitter);

    for (let k = 0; k < 2; k++) {
      const halo = new T.Mesh(haloGeo, p.cyanHalo);
      halo.position.y = 9.85;
      halo.rotation.y = (k * Math.PI) / 2;
      pylon.add(halo);
    }

    // Catenary power cable from pylon tip to Protocol Core crown.
    const start = new T.Vector3(px, 9.75, pz);
    const mid = start.clone().lerp(coreAnchor, 0.5);
    mid.y -= 1.85;
    const curve = new T.QuadraticBezierCurve3(start, mid, coreAnchor);
    const cable = new T.Mesh(new T.TubeGeometry(curve, 18, 0.045, 6, false), p.darkSteel);
    cable.castShadow = false;
    staticStage.add(cable);

    // Two traveling cyan energy pulses per power line.
    for (let k = 0; k < 2; k++) {
      pulseSpecs.push({ curve, phase: idx * 0.23 + k * 0.5, speed: 0.32 });
    }
  });

  const pulseMesh = new T.InstancedMesh(pulseGeo, p.protocolCyan, pulseSpecs.length);
  pulseMesh.frustumCulled = false;
  root.add(pulseMesh);

  // Two Heavy AIC Ore Refinery / Extractor Units flanking the apron.
  const turbines: T.Object3D[] = [];
  const pipeGeo = new T.CylinderGeometry(0.24, 0.24, 4.2, 10);
  const hubGeo = new T.CylinderGeometry(0.92, 0.92, 0.22, 16);
  const tmp = new T.Object3D();

  function buildRefinery(x: number, z: number, yaw: number) {
    const unit = new T.Group();
    unit.position.set(x, 0, z);
    unit.rotation.y = yaw;
    staticStage.add(unit);

    // Armored industrial base & white/gunmetal upper housing.
    addBox(unit, 5.2, 0.55, 3.6, p.gunmetal, 0, 0.27, 0);
    addBox(unit, 5.28, 0.22, 3.66, p.hazard, 0, 0.62, 0);
    addBox(unit, 4.4, 2.8, 2.8, p.armorWhite, -0.15, 2.1, 0);
    addBox(unit, 1.5, 3.4, 2.95, p.gunmetal, 1.65, 2.4, 0);
    addBox(unit, 4.55, 0.45, 0.32, p.yellow, -0.15, 3.35, 1.38);
    addBox(unit, 4.55, 0.45, 0.32, p.yellow, -0.15, 3.35, -1.38);

    // Incandescent amber furnace observation slits.
    addBox(unit, 2.2, 0.28, 0.08, p.originiumGlow, -0.35, 2.25, 1.42, false);
    addBox(unit, 2.2, 0.28, 0.08, p.originiumGlow, -0.35, 1.72, 1.42, false);
    // Cyan telemetry status bar.
    addBox(unit, 0.85, 0.14, 0.08, p.protocolCyan, 1.65, 3.65, 1.49, false);

    // Twin copper exhaust pipes & overhead cooling silos.
    for (const pz of [-0.72, 0.72]) {
      const pipe = new T.Mesh(pipeGeo, p.copper);
      pipe.position.set(1.65, 5.4, pz);
      pipe.castShadow = true;
      pipe.receiveShadow = true;
      unit.add(pipe);
    }

    // Spinning side exhaust turbine wheel (world-placed dynamic sub-group).
    const fanMount = new T.Group();
    fanMount.position.set(x, 0, z);
    fanMount.rotation.y = yaw;
    const fan = new T.Group();
    fan.position.set(-2.38, 2.15, 0);
    const hub = new T.Mesh(hubGeo, p.darkSteel);
    hub.rotation.z = Math.PI / 2;
    fan.add(hub);
    const blades = new T.InstancedMesh(UNIT_BOX, p.armorSlate, 6);
    blades.frustumCulled = false;
    for (let i = 0; i < 6; i++) {
      tmp.position.set(0, 0, 0);
      tmp.rotation.set((i * Math.PI) / 3, 0, 0);
      tmp.scale.set(0.16, 1.6, 0.24);
      tmp.updateMatrix();
      blades.setMatrixAt(i, tmp.matrix);
    }
    blades.instanceMatrix.needsUpdate = true;
    fan.add(blades);
    fanMount.add(fan);
    root.add(fanMount);
    turbines.push(fan);
  }

  buildRefinery(8.6, -3.4, -0.32);
  buildRefinery(-9.6, -4.4, 0.52);

  // Elevated Automated Ore Conveyor Bridge connecting the right Originium vein
  // to the right-flank refinery (x = 15.6 -> 7.2, z = 1.8 -> -2.1).
  const convStart = new T.Vector3(15.6, 2.05, 1.8);
  const convEnd = new T.Vector3(7.2, 2.05, -2.1);
  const convDelta = convEnd.clone().sub(convStart);
  const convLen = convDelta.length();
  const convYaw = Math.atan2(convDelta.x, convDelta.z);

  const staticConveyor = new T.Group();
  staticConveyor.position.copy(convStart).lerp(convEnd, 0.5);
  staticConveyor.rotation.y = convYaw;
  staticStage.add(staticConveyor);

  // Conveyor truss deck, side yellow rails, and support stanchions.
  addBox(staticConveyor, 1.25, 0.22, convLen, p.gunmetal, 0, -0.1, 0);
  addBox(staticConveyor, 0.12, 0.34, convLen, p.yellow, -0.64, 0.08, 0);
  addBox(staticConveyor, 0.12, 0.34, convLen, p.yellow, 0.64, 0.08, 0);
  for (let s = -1; s <= 1; s++) {
    const z = s * (convLen * 0.34);
    addBox(staticConveyor, 0.24, 2.1, 0.24, p.darkSteel, -0.55, -1.1, z);
    addBox(staticConveyor, 0.24, 2.1, 0.24, p.darkSteel, 0.55, -1.1, z);
  }

  // 16 Continuously advancing glowing Originium ore canisters (2 InstancedMeshes).
  const convDyn = new T.Group();
  convDyn.position.copy(staticConveyor.position);
  convDyn.rotation.y = convYaw;
  root.add(convDyn);

  const canisterCount = 16;
  const canisterShells = new T.InstancedMesh(UNIT_BOX, p.darkSteel, canisterCount);
  canisterShells.castShadow = true;
  canisterShells.frustumCulled = false;
  const canisterCores = new T.InstancedMesh(UNIT_BOX, p.originiumGlow, canisterCount);
  canisterCores.frustumCulled = false;
  convDyn.add(canisterShells, canisterCores);

  // Six Tactical Patrol Drones orbiting the Protocol Core and Originium flanks.
  const droneSpecs = [
    { radius: 7.4, height: 6.2, speed: 0.42, phase: 0.4, cx: -1.5, cz: -2.0 },
    { radius: 9.2, height: 8.8, speed: -0.34, phase: 2.3, cx: -1.5, cz: -2.0 },
    { radius: 6.1, height: 11.4, speed: 0.51, phase: 4.1, cx: -1.5, cz: -2.0 },
    { radius: 4.4, height: 4.6, speed: 0.58, phase: 1.1, cx: 8.6, cz: -3.4 },
    { radius: 4.8, height: 4.9, speed: -0.49, phase: 3.7, cx: -8.5, cz: 3.5 },
    { radius: 11.5, height: 13.0, speed: 0.26, phase: 5.2, cx: -1.5, cz: -2.0 },
  ];

  const droneCount = droneSpecs.length;
  const droneHulls = new T.InstancedMesh(UNIT_BOX, p.armorWhite, droneCount);
  droneHulls.castShadow = true;
  droneHulls.frustumCulled = false;
  const droneWings = new T.InstancedMesh(UNIT_BOX, p.yellow, droneCount);
  droneWings.castShadow = true;
  droneWings.frustumCulled = false;
  const droneEyes = new T.InstancedMesh(UNIT_BOX, p.protocolCyan, droneCount);
  droneEyes.frustumCulled = false;
  const droneScans = new T.InstancedMesh(
    new T.ConeGeometry(0.75, 2.1, 12, 1, true),
    p.protocolField,
    droneCount,
  );
  droneScans.frustumCulled = false;
  root.add(droneHulls, droneWings, droneEyes, droneScans);

  const hullLocal = new T.Matrix4().makeScale(0.76, 0.24, 0.92);
  const wingLocal = new T.Matrix4()
    .makeTranslation(0, 0.04, 0)
    .multiply(new T.Matrix4().makeScale(1.42, 0.08, 0.28));
  const eyeLocal = new T.Matrix4()
    .makeTranslation(0, -0.02, 0.48)
    .multiply(new T.Matrix4().makeScale(0.32, 0.1, 0.08));
  const scanLocal = new T.Matrix4().makeTranslation(0, -1.2, 0);
  const partMat = new T.Matrix4();
  const pt = new T.Vector3();

  return {
    update(time: number) {
      // Traveling power-line cyan pulses.
      tmp.rotation.set(0, 0, 0);
      tmp.scale.set(1, 1, 1);
      for (let i = 0; i < pulseSpecs.length; i++) {
        const orb = pulseSpecs[i];
        const t = (time * orb.speed + orb.phase) % 1;
        orb.curve.getPoint(t, pt);
        tmp.position.copy(pt);
        tmp.updateMatrix();
        pulseMesh.setMatrixAt(i, tmp.matrix);
      }
      pulseMesh.instanceMatrix.needsUpdate = true;

      // Spinning refinery exhaust turbines.
      for (let i = 0; i < turbines.length; i++) {
        turbines[i].rotation.x = time * (i % 2 === 0 ? 3.2 : -2.7);
      }

      // Advancing Originium ore canisters along the conveyor belt.
      tmp.rotation.set(0, 0, 0);
      for (let i = 0; i < canisterCount; i++) {
        const t = (time * 0.14 + i / canisterCount) % 1;
        const z = (t - 0.5) * (convLen - 0.8);
        tmp.position.set(0, 0.22, z);
        tmp.scale.set(0.46, 0.36, 0.58);
        tmp.updateMatrix();
        canisterShells.setMatrixAt(i, tmp.matrix);
        tmp.position.set(0, 0.38, z);
        tmp.scale.set(0.28, 0.22, 0.38);
        tmp.updateMatrix();
        canisterCores.setMatrixAt(i, tmp.matrix);
      }
      canisterShells.instanceMatrix.needsUpdate = true;
      canisterCores.instanceMatrix.needsUpdate = true;

      // Orbiting patrol drones (composed from parent drone transform × part local).
      tmp.scale.set(1, 1, 1);
      for (let i = 0; i < droneSpecs.length; i++) {
        const d = droneSpecs[i];
        const a = time * d.speed + d.phase;
        const x = d.cx + Math.cos(a) * d.radius;
        const z = d.cz + Math.sin(a) * d.radius;
        const y = d.height + Math.sin(time * 2.1 + d.phase) * 0.38;
        const dir = d.speed >= 0 ? 1 : -1;
        tmp.position.set(x, y, z);
        tmp.rotation.set(0, Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir), -0.14 * dir);
        tmp.updateMatrix();

        partMat.multiplyMatrices(tmp.matrix, hullLocal);
        droneHulls.setMatrixAt(i, partMat);
        partMat.multiplyMatrices(tmp.matrix, wingLocal);
        droneWings.setMatrixAt(i, partMat);
        partMat.multiplyMatrices(tmp.matrix, eyeLocal);
        droneEyes.setMatrixAt(i, partMat);
        partMat.multiplyMatrices(tmp.matrix, scanLocal);
        droneScans.setMatrixAt(i, partMat);
      }
      droneHulls.instanceMatrix.needsUpdate = true;
      droneWings.instanceMatrix.needsUpdate = true;
      droneEyes.instanceMatrix.needsUpdate = true;
      droneScans.instanceMatrix.needsUpdate = true;
    },
  };
}
