import * as T from '@tide3d/three';
import * as N from '@tide3d/three/webgpu';
import { type Level } from '@tide3d/engine';
import { Geometry } from '@tide3d/engine/forge';
import { type NetworkFlow } from '@tide3d/engine/kits';
import { HERO_TANKER_KEY, VEHICLE_COUNT, WALKER_COUNT } from './world';

// One static mesh per material. The UVs on the articulated parts hold the
// signed swing at the free end and the foot clearance above the pavement.
export function model() {
  const parts: T.BufferGeometry[] = [];
  const colors: number[] = [];
  const color = new T.Color();
  function add(part: T.BufferGeometry, paint: number, swing = 0, lift = 0, pivot = 0) {
    color.setHex(paint);
    const { position, uv } = part.attributes;
    for (let i = 0; i < position.count; i++) {
      colors.push(color.r, color.g, color.b);
      const weight = position.getY(i) < pivot ? 1 : 0;
      uv.setXY(i, weight * swing, weight * lift);
    }
    parts.push(part);
  }
  return {
    add,
    box(
      paint: number,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      swing = 0,
      lift = 0,
    ) {
      const part = new T.BoxGeometry(w, h, d).translate(x, y, z);
      add(part, paint, swing, lift, y);
    },
    build() {
      const geometry = Geometry.merge(parts);
      for (const part of parts) part.dispose();
      geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
      return geometry;
    },
  };
}

function truck() {
  // Yard tractors face local -Z. Keep the bumpers inside a queued slot.
  const body = model();
  const lamps = model();
  body.box(0x24354c, 0, 0.28, 0, 1.4, 0.24, 1.41);
  body.box(0xf4852e, 0, 0.6, -0.32, 1.42, 0.56, 0.73);
  body.box(0x224561, 0, 1, -0.32, 1.28, 0.36, 0.64);
  body.box(0xffbe53, 0, 1.23, -0.335, 1.42, 0.14, 0.74);
  body.box(0x7192a6, 0, 0.98, -0.65, 1.14, 0.21, 0.04);
  body.box(0xeab54a, 0, 0.77, 0.37, 1.25, 0.8, 0.61);
  for (const side of [-1, 1]) {
    body.box(0x495062, side * 0.43, 0.8, 0.37, 0.09, 0.8, 0.64);
    for (const z of [-0.43, 0.43]) {
      body.add(
        new T.CylinderGeometry(0.23, 0.23, 0.22, 8)
          .rotateZ(Math.PI / 2)
          .translate(side * 0.66, 0.23, z),
        0x172637,
      );
    }
    lamps.box(0xfff7cd, side * 0.47, 0.66, -0.691, 0.41, 0.21, 0.061);
    lamps.box(0xfff7cd, side * 0.48, 1.312, -0.57, 0.21, 0.055, 0.15);
    lamps.box(0xff4030, side * 0.54, 0.6, 0.67, 0.23, 0.25, 0.06);
  }
  return { body: body.build(), lamps: lamps.build() };
}

export function worker(keeper = false) {
  const body = model();
  const jacket = keeper ? 0xffb548 : 0x32b1bd;
  const hat = keeper ? 0x75ffe5 : 0xffd369;
  for (const s of [-1, 1]) {
    body.box(0x264467, s * 0.105, 0.36, 0, 0.17, 0.7, 0.19, s * 0.23, 0.09);
    body.box(jacket, s * 0.263, 0.98, 0, 0.13, 0.62, 0.15, -s * 0.27, 0.065);
  }
  body.box(jacket, 0, 1, 0, 0.42, 0.65, 0.27);
  body.box(0xc9fff4, 0, 1.1, 0, 0.43, 0.1, 0.29);
  body.box(0xb9724e, 0, 1.45, 0, 0.29, 0.29, 0.28);
  body.box(hat, 0, 1.63, -0.025, 0.36, 0.15, 0.38);
  return body.build();
}

export function stride() {
  // A distance phase makes a stationary agent hold its pose automatically.
  const phase = N.positionWorld.x.add(N.positionWorld.z).mul(3.75);
  const swing = N.sin(phase);
  const weights = N.uv();
  return N.positionLocal.add(N.vec3(0, weights.y.mul(swing.mul(swing)), weights.x.mul(swing)));
}

function oilBarrel() {
  const tank = model();
  for (const [x, radius, length, paint] of [
    [0, 0.36, 1.32, 0xffeacc],
    [-0.45, 0.38, 0.09, 0xaa3728],
    [0.45, 0.38, 0.09, 0xaa3728],
  ]) {
    tank.add(
      new T.CylinderGeometry(radius, radius, length, 12)
        .rotateZ(Math.PI / 2)
        .translate(x, 1.14, 0.35),
      paint,
    );
  }
  tank.box(0x3a5060, 0, 1.54, 0.35, 0.31, 0.11, 0.29);
  return tank.build();
}

export function drone(level: Level, black?: T.MeshBasicMaterial) {
  const shell = model();
  shell.box(0x982438, 0, 0, 0, 1.8, 0.84, 1.25);
  shell.box(0xff3d34, 0, 0.1, 0, 3.4, 0.26, 0.4);
  shell.box(0x16283d, 0, 0.06, 0.62, 1.48, 0.45, 0.22);
  shell.box(0xffba60, 0, 0.03, 0.75, 1.12, 0.19, 0.1);
  const chassis = new T.Mesh(
    level.own(shell.build()),
    black ?? level.own(new T.MeshBasicMaterial({ vertexColors: true })),
  );
  const blade = level.own(new T.BoxGeometry(1.86, 0.088, 0.28));
  const warning = black ?? level.own(new T.MeshBasicMaterial({ color: 0xff4637 }));
  const rotors = [-1, 1].map((s) => {
    const rotor = new T.Mesh(blade, warning);
    rotor.position.set(s * 1.59, 0.38, 0);
    chassis.add(rotor);
    return rotor;
  });
  const target = new T.Mesh(level.own(new T.RingGeometry(2.05, 2.24, 36)), warning);
  target.rotation.x = -Math.PI / 2;
  level.add(chassis, target);
  return (tick: number, raid: { x: number; z: number; progress: number } | null) => {
    chassis.visible = target.visible = !!raid;
    if (!raid) return;
    chassis.position.set(raid.x, 4.1 - raid.progress * 2.4 + 0.19 * Math.sin(tick * 0.13), raid.z);
    chassis.rotation.y = 0.42 * Math.sin(tick * 0.04);
    target.position.set(raid.x, 0.23, raid.z);
    target.scale.setScalar(1 + 0.11 * Math.sin(tick * 0.19));
    rotors[0].rotation.y = tick * 0.77;
    rotors[1].rotation.y = -tick * 0.77;
  };
}

function paintIds(mesh: T.InstancedMesh, start: number, network?: NetworkFlow) {
  const color = new T.Color();
  for (let i = 0; i < mesh.count; i++) {
    const id = start + (network ? network.idAt(i) : i);
    color.setRGB((id >> 16) / 255, ((id >> 8) & 255) / 255, (id & 255) / 255, T.SRGBColorSpace);
    mesh.setColorAt(i, color);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.frustumCulled = false;
}

export function mountTraffic(
  level: Level,
  vehicles: NetworkFlow,
  walkers: NetworkFlow,
  idPass: boolean,
) {
  const { body, lamps } = truck();
  const truckGeo = level.own(body);
  const truckMat = level.own(
    idPass
      ? new T.MeshBasicMaterial()
      : new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.15 }),
  );
  const lightMat = level.own(new T.MeshBasicMaterial({ vertexColors: !idPass }));
  const positionNode = stride();
  const workerMat = level.own(
    idPass
      ? new N.MeshBasicNodeMaterial({ positionNode })
      : new N.MeshStandardNodeMaterial({ positionNode, vertexColors: true, roughness: 0.75 }),
  );
  const trucks = level.own(new T.InstancedMesh(truckGeo, truckMat, VEHICLE_COUNT));
  const lights = level.own(new T.InstancedMesh(level.own(lamps), lightMat, VEHICLE_COUNT));
  const people = level.own(new T.InstancedMesh(level.own(worker()), workerMat, WALKER_COUNT));
  trucks.castShadow = trucks.receiveShadow = !idPass;
  if (idPass) {
    paintIds(trucks, 1);
    paintIds(lights, 1);
  } else {
    vehicles.bind(trucks, lights);
    walkers.bind(people);
  }
  const tanker = new T.Mesh(
    level.own(oilBarrel()),
    level.own(
      idPass
        ? new T.MeshBasicMaterial({ color: 0x000001 })
        : new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.33, metalness: 0.35 }),
    ),
  );
  level.add(trucks, lights, people, tanker);
  return {
    pickProxy: level.own(new T.InstancedMesh(truckGeo, truckMat, VEHICLE_COUNT)),
    update() {
      const oil = vehicles.get(HERO_TANKER_KEY)!;
      tanker.position.set(oil.x, 0, oil.z);
      tanker.rotation.y = oil.yaw;
      if (!idPass) return;
      vehicles.sync(trucks, lights);
      walkers.sync(people);
      paintIds(people, VEHICLE_COUNT + 1, walkers);
    },
  };
}
