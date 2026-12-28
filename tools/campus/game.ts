import * as T from 'three';
import { Run, road, lap, stops } from './course';
import { campus, cube, drum, cone, flat, lit, paint, population, put } from './world';

function van() {
  const group = new T.Group();
  function part(
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    shape: T.BufferGeometry = cube,
  ) {
    const piece = new T.Mesh(shape, new T.MeshLambertMaterial({ color }));
    piece.position.set(x, y, z);
    piece.scale.set(w, h, d);
    piece.castShadow = piece.receiveShadow = true;
    group.add(piece);
    return piece;
  }
  const red = 0xff4328,
    white = 0xfff4d9,
    black = 0x182d43;
  part(black, 0, 0.5, 0, 1.87, 0.28, 3.48);
  part(red, 0, 1.07, 0, 2, 0.98, 3.5);
  part(0x295d72, 0, 1.74, 0.18, 1.89, 0.88, 2.95);
  part(white, 0, 2.23, 0.18, 2.04, 0.18, 3.11);
  part(red, 0, 1.33, 1.72, 2, 0.45, 0.18);
  part(white, 0, 0.65, 1.76, 2.03, 0.15, 0.18);
  part(black, 0, 0.9, 1.76, 0.65, 0.2, 0.08);
  part(white, 0, 0.9, 1.81, 0.53, 0.1, 0.04);
  part(white, 0, 1.32, 1.828, 0.58, 0.32, 0.045);
  for (const side of [-1, 1]) {
    part(red, 0.914 * side, 1.78, 1.61, 0.17, 0.86, 0.22);
    part(red, side * 0.35, 1.77, 1.68, 0.08, 0.83, 0.08);
    part(red, side * 0.135, 1.38, 1.86, 0.32, 0.048, 0.03).rotation.z = side * 0.5;
    part(white, side * 0.81, 1.13, 1.82, 0.21, 0.24, 0.08);
    part(0xffbc26, side * 0.81, 1.31, 1.82, 0.21, 0.11, 0.08);
    part(black, side * 1.11, 1.74, -1.09, 0.32, 0.21, 0.18);
    for (const z of [-1.05, 1.08])
      part(black, side * 0.94, 0.53, z, 0.4, 0.28, 0.4, drum).rotation.z = Math.PI / 2;
  }
  part(0xcb7c38, 0, 2.55, 0.2, 1.26, 0.5, 1.55);
  part(0xffdf91, 0, 2.56, 0.2, 0.18, 0.52, 1.57);
  return group;
}

// Camera-local indicators also work on hosts with no text or DOM layout.
function dashboard(camera: T.PerspectiveCamera) {
  const group = new T.Group();
  camera.add(group);
  function tile(x: number, y: number, w: number, h: number, color: number, z = 0) {
    const m = new T.Mesh(cube, new T.MeshBasicMaterial({ color }));
    m.position.set(x, y, z);
    m.scale.set(w, h, 0.002);
    group.add(m);
    return m;
  }
  const health = [0, 1, 2].map((i) => {
    tile(i * 0.068, 0, 0.063, 0.036, 0x152737);
    return tile(i * 0.068, 0, 0.05, 0.023, 0xff5639, 0.003);
  });
  const score = stops.map((_, i) => tile(-0.02 + i * 0.014, -0.047, 0.011, 0.026, 0x233753));
  const end = tile(0.17, -0.093, 0.388, 0.028, 0x32f3c5);
  return (run: Run) => {
    const h = Math.tan((camera.fov * Math.PI) / 360);
    group.position.set(-h * camera.aspect + 0.076, h - 0.076, -1);
    health.forEach((m, i) => (m.visible = i < run.lives));
    score.forEach((m, i) => m.material.color.setHex(i < run.score ? 0xffcf3f : 0x233753));
    end.visible = run.done;
    end.material.color.setHex(run.lives ? 0x43ffbc : 0xff5833);
  };
}

export function start(mode: 'avenue' | 'rain' | 'aerial') {
  const wet = mode === 'rain',
    wide = mode === 'aerial';
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = !wide;
  document.body.appendChild(renderer.domElement);
  const scene = new T.Scene();
  const sky = wet ? 0x46537a : 0x9ee1ff;
  scene.background = new T.Color(sky);
  scene.fog = wet ? new T.FogExp2(sky, 0.012) : new T.Fog(sky, wide ? 230 : 36, wide ? 890 : 337);
  const camera = new T.PerspectiveCamera(wide ? 50 : 64, 1, 0.18, 1650);
  function resize() {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  }
  resize();
  window.addEventListener('resize', resize);
  const sun = new T.DirectionalLight(wet ? 0xb4ceff : 0xfff1d6, wet ? 1.5 : 2.21);
  sun.castShadow = !wide;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -44,
    right: 44,
    bottom: -44,
    top: 44,
    near: 1,
    far: 170,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  scene.add(
    camera,
    sun,
    sun.target,
    new T.HemisphereLight(wet ? 0x9eb1ff : 0xfffdff, wet ? 0x92608a : 0xffd6cf, wet ? 1.13 : 1.82),
  );
  const world = campus(scene, wet);
  const hero = van();
  scene.add(hero);
  const hud = dashboard(camera);
  // Cool shadows at street level, per-instance paint above. Colouring one
  // clone keeps the other uncoloured boxes on their original shared geometry.
  const geometry = wet ? cube.clone() : cube;
  const paintMaterial = wet ? lit.clone() : lit;
  if (wet) {
    const p = geometry.getAttribute('position');
    const colors = new T.BufferAttribute(new Uint8Array(p.count * 3), 3, true);
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) + 0.5;
      colors.setXYZ(i, 0.28 + 0.72 * t, 0.48 + 0.52 * t, 0.8 + 0.2 * t);
    }
    geometry.setAttribute('color', colors);
    paintMaterial.vertexColors = true;
  }
  const traffic = new T.InstancedMesh(
    geometry,
    paintMaterial,
    population.people * 2 + population.traffic * 2,
  );
  traffic.frustumCulled = false;
  traffic.castShadow = traffic.receiveShadow = true;
  scene.add(traffic);
  const ring = new T.TorusGeometry(1.36, 0.15, 6, 24);
  const gates = stops.map(({ at, parcel, barrier }) => {
    const g = new T.Group();
    const p = road(at, parcel),
      b = road(at, barrier);
    const sign = new T.Mesh(ring, new T.MeshBasicMaterial({ color: 0xffc43f }));
    sign.position.set(p.x, 1.73, p.z);
    sign.rotation.y = p.a;
    const gift = new T.Mesh(cube, new T.MeshLambertMaterial({ color: 0x00e7c2 }));
    gift.position.copy(sign.position);
    gift.scale.setScalar(1.12);
    const ribbon = new T.Mesh(cube, new T.MeshBasicMaterial({ color: 0xfff9d3 }));
    ribbon.scale.set(0.2, 1.02, 1.02);
    gift.add(ribbon);
    const danger = new T.Mesh(cone, new T.MeshLambertMaterial({ color: 0xff4d1a }));
    danger.position.set(b.x, 1.19, b.z);
    danger.scale.set(0.93, 2.14, 0.93);
    const band = new T.Mesh(drum, new T.MeshBasicMaterial({ color: 0xfff0d4 }));
    band.scale.set(0.58, 0.13, 0.58);
    danger.add(band);
    g.add(gift, danger, sign);
    scene.add(g);
    return { g, gift };
  });
  const drops = new T.InstancedMesh(cube, flat, wet ? 480 : 0);
  drops.frustumCulled = false;
  if (wet) {
    scene.add(drops);
    for (let i = 0; i < drops.count; i++)
      put(
        drops,
        i,
        0xbddafa,
        ((i * 271) % 431) / 14 - 15,
        0,
        7 - ((i * 113) % 401) / 11,
        0.019,
        0.55,
        0.019,
        0,
        0,
        -0.16,
      );
  }
  // Use fixed colours and update only the transform of each moving part.
  for (let i = 0; i < traffic.count / 2; i++) {
    const person = i < population.people;
    put(
      traffic,
      2 * i,
      paint[(person ? i : i - population.people) % 6],
      0,
      person ? 1.03 : 0.78,
      0,
      1,
      person ? 1.38 : 1,
      1,
    );
    put(
      traffic,
      2 * i + 1,
      person ? 0xb9764e : 0x233c52,
      0,
      person ? 1.96 : 1.55,
      0,
      1,
      person ? 0.47 : 0.62,
      1,
    );
  }
  function actor(i: number, p: ReturnType<typeof road>, w: number, d: number) {
    const data = traffic.instanceMatrix.array,
      k = i * 16,
      c = Math.cos(p.a),
      s = Math.sin(p.a);
    data[k] = c * w;
    data[k + 2] = -s * w;
    data[k + 8] = s * d;
    data[k + 10] = c * d;
    data[k + 12] = p.x;
    data[k + 14] = p.z;
  }

  let run = new Run(),
    last: number | undefined,
    time = 0;
  function move(x: number) {
    if (run.done) run = new Run();
    run.steer(x / innerWidth - 0.5);
  }
  document.addEventListener('mousemove', (e) => move(e.clientX));
  document.addEventListener('touchmove', (e) => move(e.touches[0].clientX));
  renderer.domElement.style.touchAction = 'none';
  Object.assign(globalThis, {
    campus: {
      renderer,
      population,
      buildings: world.buildings,
      instances: world.instances,
      get state() {
        return run;
      },
    },
  });
  renderer.setAnimationLoop((ms) => {
    const dt = last !== undefined ? Math.min(0.1, (ms - last) * 0.001) : 0;
    last = ms;
    time += dt;
    run.step(dt);
    hud(run);
    const { x, z, a } = road(run.distance, run.lane);
    hero.position.set(x, 0.13, z);
    hero.rotation.y = a;
    const eye = road(run.distance - 8.65, run.lane * 0.68);
    const aim = road(run.distance + 8, run.lane * 0.45);
    if (wide) {
      camera.position.set(-55 + time * 9, 207, 307);
      camera.lookAt(121, 8, 0);
    } else {
      camera.position.set(eye.x, 5.25, eye.z);
      camera.lookAt(aim.x, 2.35, aim.z);
    }
    sun.position.set(x - 43, 67, z + 16);
    sun.target.position.set(x, 0, z - 10);
    world.update(wide ? 120 : x, wide ? 0 : z, wide);
    let j = 0;
    for (let i = 0; i < population.people; i++) {
      const p = road((lap * i) / population.people + time * (i % 2 ? 1.4 : -1.6), i % 2 ? 10 : -10);
      actor(j++, p, 0.61, 0.48);
      actor(j++, p, 0.45, 0.46);
    }
    for (let i = 0; i < population.traffic; i++) {
      const p = road(
        (lap * i) / population.traffic + time * (i % 2 ? 11 : -8),
        i % 2 ? 7.34 : -7.34,
      );
      actor(j++, p, 1.28, 2.94);
      actor(j++, p, 1.16, 1.77);
    }
    traffic.instanceMatrix.needsUpdate = true;
    gates.forEach(({ g, gift }, i) => {
      g.visible = i >= run.next && stops[i].at < run.distance + (wide ? lap : 210);
      gift.rotation.set(0.2, time * 2, 0.15);
    });
    if (wet) {
      drops.position.set(x, 0, z);
      for (let i = 0; i < drops.count; i++)
        drops.instanceMatrix.array[i * 16 + 13] =
          ((((i * 137 - time * 600) % 499) + 499) % 499) / 31;
      drops.instanceMatrix.needsUpdate = true;
    }
    renderer.render(scene, camera);
  });
}
