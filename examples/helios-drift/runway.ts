import * as T from '@tide3d/three';

function steel(color: number) {
  return new T.MeshStandardMaterial({
    color,
    metalness: 0.34,
    roughness: 0.31,
    side: T.DoubleSide,
  });
}
function signal(color: number, power = 2.5) {
  return new T.MeshStandardMaterial({
    color: 0x000000,
    emissive: color,
    emissiveIntensity: power,
    side: T.DoubleSide,
  });
}

export function runway(scene: T.Scene) {
  const silver = steel(0xb1cce2),
    black = steel(0x262441),
    alloy = steel(0x57608b),
    yellow = steel(0xff7b05),
    pink = signal(0xff4270, 3.3),
    blue = signal(0x30e8ff, 3.4),
    gold = signal(0xff8412, 4.6);
  const cube = new T.BoxGeometry();
  const ring = new T.TorusGeometry(3.66, 0.123, 8, 72);
  const halo = new T.TorusGeometry(3.54, 0.043, 8, 84);
  const arc = new T.TorusGeometry(3.87, 0.128, 6, 10, 0.61);
  const pulse = new T.TorusGeometry(3.5, 0.027, 6, 64);
  const points = [
    [0, 0, -15],
    [0, 0, -47],
    [0, 0, -84],
    [15, 5, -119],
    [28, 10, -146],
    [44, 12, -178],
  ];
  const done = new Set<number>();
  const relay = points.map(([x, y, z], i) => {
    const g = new T.Group();
    g.position.set(x, y, z);
    scene.add(g);
    const rim = new T.Mesh(ring, black);
    const emitter = new T.Mesh(halo, gold);
    const wave = new T.Mesh(pulse, blue);
    wave.visible = false;
    g.add(rim, emitter, wave);
    const rotor = new T.Group();
    g.add(rotor);
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const part = new T.Mesh(arc, k % 2 === 0 ? silver : yellow);
      part.rotation.z = a + 0.087;
      rotor.add(part);
    }
    // Internal couplers are stationary relative to the route.
    const grips = new T.InstancedMesh(cube, alloy, 8);
    const bars = new T.InstancedMesh(cube, silver, 8);
    const strobes = new T.InstancedMesh(cube, pink, 8);
    const dummy = new T.Object3D();
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      function place(m: T.InstancedMesh, d: number, z: number, w: number, h: number, len: number) {
        dummy.position.set(-d * Math.sin(a), d * Math.cos(a), z);
        dummy.scale.set(w, h, len);
        dummy.rotation.z = a;
        dummy.updateMatrix();
        m.setMatrixAt(k, dummy.matrix);
      }
      place(grips, 3.755, 0, 0.65, 0.56, 0.84);
      place(bars, 3.612, 0.238, 0.49, 0.43, 0.52);
      place(strobes, 3.701, 0.53, 0.365, 0.078, 0.085);
    }
    g.add(grips, bars, strobes);
    return { g, i, rotor, wave, emitter, strobes, start: -100 };
  });
  // Transit bridges keep a separate altitude band below the pilot.
  const traffic = [] as { rail: T.CatmullRomCurve3; shuttles: T.Group[] }[];
  for (let k = 0; k < 3; k++) {
    const knots: T.Vector3[] = [];
    for (let j = -8; j <= 8; j++) {
      knots.push(
        new T.Vector3(
          j * 14,
          -9 - k * 2 + Math.sin(j * 0.65 + k) * 2,
          -28 + Math.sin(j * 0.46 - k) * 23 - k * 18,
        ),
      );
    }
    const rail = new T.CatmullRomCurve3(knots);
    scene.add(new T.Mesh(new T.TubeGeometry(rail, 152, 0.49, 6), black));
    for (const y of [-0.33, 0.27]) {
      const trace = new T.Mesh(new T.TubeGeometry(rail, 152, 0.417, 8), y > 0 ? blue : pink);
      trace.position.y = y;
      scene.add(trace);
    }
    const shuttles = [];
    for (let j = 0; j < 6; j++) {
      const tram = new T.Group();
      const body = new T.Mesh(cube, j % 2 === 0 ? silver : yellow);
      body.scale.set(1, 0.72, 2.8);
      const nose = new T.Mesh(cube, gold);
      nose.scale.set(0.78, 0.19, 2.9);
      const panes = new T.Mesh(cube, black);
      panes.scale.set(1.024, 0.251, 2.1);
      panes.position.y = 0.09;
      tram.add(body, nose, panes);
      shuttles.push(tram);
      scene.add(tram);
    }
    traffic.push({ rail, shuttles });
  }
  // Shuttle taxis and long-wave contrails cross at two distinct altitudes.
  const hulls = new T.InstancedMesh(cube, alloy, 24);
  const fins = new T.InstancedMesh(cube, black, 24);
  const trails = new T.InstancedMesh(cube, blue, 24);
  const ports = new T.InstancedMesh(cube, gold, 24);
  const pose = new T.Object3D();
  for (const batch of [hulls, fins, trails, ports]) {
    batch.frustumCulled = false;
    batch.instanceMatrix.setUsage(T.DynamicDrawUsage);
    scene.add(batch);
  }
  const next = new T.Vector3();
  return (time: number, p: T.Vector3) => {
    for (const node of relay) {
      if (
        !done.has(node.i) &&
        Math.abs(p.z - node.g.position.z) < 0.56 &&
        p.distanceToSquared(node.g.position) < 9.6
      ) {
        done.add(node.i);
        node.emitter.material = blue;
        node.strobes.material = blue;
        node.start = time;
      }
      node.rotor.rotation.z = time * (0.12 + node.i * 0.05);
      const elapsed = time - node.start;
      node.wave.visible = elapsed >= 0 && elapsed < 1;
      if (node.wave.visible) node.wave.scale.setScalar(1 + elapsed * 2.5);
    }
    for (const { rail, shuttles } of traffic) {
      shuttles.forEach((o, i) => {
        const u = (i / 6 + time * (0.039 + 0.004 * i)) % 1;
        rail.getPointAt(u, o.position);
        rail.getPointAt(Math.min(u + 0.001, 1), next);
        o.position.y += 1.08;
        next.y += 1.08;
        o.lookAt(next);
      });
    }
    for (let i = 0; i < 24; i++) {
      const face = i % 2 === 0 ? -1 : 1;
      const x = face * (((time * (7 + (i % 5)) + i * 57 + 18) % 146) - 73);
      const y = (i % 4 === 0 ? 9.6 : 4.7) + (i % 8) * 0.73 + Math.sin(time * 0.69 + i * 12) * 0.54;
      const z = -19 - ((i * 17) % 83);
      const lift = Math.sin(i * 0.7) * 0.14;
      function emit(
        batch: T.InstancedMesh,
        offset: number,
        alt: number,
        w: number,
        h: number,
        l: number,
      ) {
        pose.position.set(x + face * offset, y + alt + offset * lift, z);
        pose.rotation.z = face * lift;
        pose.scale.set(w, h, l);
        pose.updateMatrix();
        batch.setMatrixAt(i, pose.matrix);
      }
      emit(hulls, 0, 0, 2.15, 0.21, 0.57);
      emit(fins, -0.24, 0.15, 1.15, 0.31, 1.95);
      emit(trails, -2.52, -0.03, 3.08, 0.025, 0.15);
      emit(ports, 0.26, 0.08, 1.11, 0.078, 0.63);
    }
    for (const batch of [hulls, fins, trails, ports]) batch.instanceMatrix.needsUpdate = true;
    return done.size;
  };
}
