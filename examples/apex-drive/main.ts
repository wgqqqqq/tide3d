import * as T from '@tide3d/three';
import { showcase, wetMirror } from '../showcase/runtime';
import { coupe } from './coupe';
import { Panels, finish, lamp, grain, clamp, type XYZ } from './surface';

function provingGround(scene: T.Scene) {
  const iron = finish(0x232a30, 0.69, 0.38);
  const metal = finish(0x576370, 0.87, 0.21);
  const base = finish(0x181e28, 0.46, 0.49);
  const black = finish(0x0b0e14, 0.35, 0.62);
  const strips = lamp(0xe3f5ff, 3.1),
    ice = lamp(0x4aaaff, 1.83),
    amber = lamp(0xff8737, 2.66);
  const floor = new T.MeshStandardMaterial({
    color: 0x28282a,
    roughness: 0.76,
    metalness: 0.15,
    ...grain(128, 0.031),
  });
  floor.normalMap?.repeat.set(6, 65);
  floor.roughnessMap?.repeat.set(6, 65);
  const lane = new T.Mesh(new T.PlaneGeometry(16, 144), floor);
  lane.rotation.x = -Math.PI / 2;
  lane.receiveShadow = true;
  scene.add(lane);
  wetMirror(scene, 0.002, 15.6, 60, 0, 0, 0.36);
  const bay = new Panels();
  bay.box(base, [0, 6.68, 0], [16, 0.45, 8]);
  for (const s of [-1, 1]) {
    bay.box(black, [s * 7.78, 3, 0], [0.38, 7, 8]);
    bay.box(metal, [s * 7.42, 0.233, 0], [0.218, 0.466, 8]);
    bay.box(iron, [s * 7.27, 5.78, 0], [2.91, 0.77, 8], [0, 0, -0.785 * s]);
    bay.box(iron, [s * 7.28, 1.39, 0], [0.64, 1.92, 8]);
    bay.box(strips, [s * 6.715, 0.57, 0], [0.048, 0.029, 7.92]);
    bay.box(ice, [s * 7.04, 2.18, 0], [0.042, 0.026, 7.91]);
    bay.box(strips, [s * 2.55, 6.12, 0], [0.42, 0.075, 7.08]);
    bay.box(metal, [s * 6.627, 0.014, 0], [0.076, 0.02, 8]);
    bay.box(strips, [s * 5.88, 0.012, 0], [0.046, 0.014, 8]);
    bay.box(iron, [s * 7.37, 3.514, 0], [0.138, 0.238, 8]);
    for (let i = 0; i < 12; i++) {
      const z = (i - 5.5) * 0.66;
      bay.box(iron, [s * 7.46, 3.55, z], [0.172, 2.45, 0.104], [0.195, 0, 0]);
      bay.box(black, [s * 6.84, 1.515, z], [0.17, 1.62, 0.088], [0.195, 0, 0]);
    }
    // Slanted light bays, each made of six smaller diffuser panels.
    for (let k = 0; k < 6; k++) {
      const t = (k - 2.5) * 0.411;
      bay.box(strips, [s * 6.623, 2.94 + t, 1.93 + t * 0.384], [0.044, 0.49, 0.27], [0.345, 0, 0]);
    }
    for (const p of [-2, -1, 0, 1, 2]) {
      bay.box(ice, [s * 6.699, 1.953, 0.1 + 0.18 * p], [0.038, 0.202, 0.069], [0.42, 0, 0]);
    }
    bay.box(black, [s * 6.989, 2.433, -2.82], [0.64, 4.86, 0.42]);
    bay.box(amber, [s * 6.631, 2.322, -2.764], [0.076, 4.535, 0.073]);
    bay.box(iron, [s * 5.817, 5.326, -2.82], [0.61, 3.248, 0.45], [0, 0, s * 0.835]);
    bay.box(amber, [s * 5.46, 5.3, -2.56], [0.076, 2.953, 0.074], [0, 0, s * 0.835]);
    bay.box(black, [s * 2.974, 6.271, -2.817], [5.16, 0.47, 0.46]);
    for (const x of [1.45, 4.14]) {
      bay.box(iron, [x * s, 0.004, 0], [0.021, 0.004, 8]);
      bay.box(iron, [x * s, 0.004, 3.852], [2.711, 0.004, 0.016]);
    }
    bay.box(ice, [s * 2.27, 5.984, -2.711], [4.27, 0.064, 0.064]);
    // Repeating acceleration markers.
    for (let k = 0; k < 5; k++) {
      bay.box(amber, [s * 6.228, 0.009, k * 0.414 - 1], [0.274, 0.009, 0.121], [0, s * 0.52, 0]);
    }
  }
  const module = bay.group(false);
  const frames = Array.from({ length: 16 }, (_, i) => {
    const section = module.clone();
    section.position.z = (i - 8) * 8;
    scene.add(section);
    return section;
  });
  return (distance: number) => {
    for (let i = 0; i < frames.length; i++) frames[i].position.z = (i - 8) * 8 - (distance % 8);
  };
}

// Soft contact under the chassis complements (and stays separate from)
// the moving directional shadow. Both use the same local vehicle origin.
function tyreContact() {
  const w = 96,
    h = 192;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = Math.abs(3.25 * ((x + 0.5) / w - 0.5));
      const dz = Math.abs(6.5 * ((y + 0.5) / h - 0.5));
      const shade = 0.82 * Math.exp(-((dx / 1.094) ** 6 + (dz / 2.288) ** 7));
      const patch = Math.exp(-(((dx - 0.9) / 0.249) ** 2 + ((dz - 1.345) / 0.318) ** 2));
      data.set([0, 0, 0, 255 * Math.min(0.99, shade + patch)], (y * w + x) * 4);
    }
  const tex = new T.DataTexture(data, w, h);
  tex.magFilter = tex.minFilter = T.LinearFilter;
  tex.needsUpdate = true;
  const shadow = new T.Mesh(
    new T.PlaneGeometry(3.25, 6.5),
    new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.013;
  return shadow;
}

showcase('studio', (scene, camera) => {
  scene.background = new T.Color(0x141c2a);
  scene.fog = new T.FogExp2(0x121e33, 0.048);
  scene.environmentIntensity = 0.66;
  const road = provingGround(scene);
  const car = coupe();
  car.chassis.add(tyreContact());
  scene.add(car.chassis);
  const key = new T.DirectionalLight(0xfff3e4, 2.12);
  key.castShadow = true;
  key.position.set(3.45, 6.59, 4.17);
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.15, far: 21 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.007;
  key.shadow.intensity = 0.9;
  scene.add(key, key.target, new T.HemisphereLight(0xd0e5ff, 0x595168, 0.69));
  function light(color: number, power: number, pos: XYZ) {
    const l = new T.PointLight(color, power, 11);
    l.position.set(...pos);
    scene.add(l);
    return l;
  }
  const rim = light(0xa2ccff, 21, [-2, 3, -3.1]);
  const tracer = light(0xffefd3, 19, [4, 3.05, 0.7]);
  light(0xc8eeff, 13, [-3.6, 2.45, 3.14]);
  light(0xff8248, 15, [1.53, 1.2, -3.28]);
  camera.near = 0.04;
  camera.far = 116;
  camera.fov = 23;
  camera.updateProjectionMatrix();

  let speed = 0,
    travel = 0,
    lateral = 0,
    steer = 0,
    time = 0,
    transition = 0,
    run = false;
  let previous = false,
    paintIndex = 0;
  const colors = [0xdc250e, 0x248ef3, 0xe6bb5e, 0xb6c3cb];
  function reset() {
    speed = travel = lateral = steer = time = transition = paintIndex = 0;
    run = false;
    car.paint.color.setHex(colors[0]);
  }
  // Keep the first frame deterministic even when the host draws before the first tick.
  camera.position.set(4.99, 1.51, 6.313);
  camera.lookAt(0, 0.58, 0.11);
  return (dt, keys) => {
    if (keys.has('KeyR')) reset();
    const swap = keys.has('KeyC');
    if (swap && !previous) {
      paintIndex = (paintIndex + 1) % colors.length;
      car.paint.color.setHex(colors[paintIndex]);
    }
    previous = swap;
    const throttle = keys.has('KeyW') || keys.has('ArrowUp');
    if (throttle) run = true;
    const brake = keys.has('KeyS') || keys.has('ArrowDown') || keys.has('Space');
    const axis =
      Number(keys.has('KeyA') || keys.has('ArrowLeft')) -
      Number(keys.has('KeyD') || keys.has('ArrowRight'));
    time += dt;
    if (run) transition = Math.min(1, transition + dt / 2.6);
    const t = transition * transition * (3 - 2 * transition);
    const acceleration = brake ? -19 : throttle ? 11 : -3;
    speed = Math.max(0, Math.min(66, speed + dt * acceleration));
    steer += (axis - steer) * (1 - Math.exp(-dt * 7));
    travel += speed * dt;
    // Stay centred as the camera sweeps across the full width of the car.
    const range = 4.48 * clamp((t - 0.54) / 0.46);
    lateral = Math.max(-range, Math.min(range, lateral + steer * Math.min(6.3, speed * 0.29) * dt));
    car.chassis.position.x = lateral;
    car.chassis.rotation.y = steer * 0.15 * clamp(speed / 6);
    car.body.rotation.z = -steer * 0.036 * clamp(speed / 10);
    for (const wheel of car.wheels) {
      wheel.carrier.rotation.y = wheel.z > 0 ? steer * 0.31 : 0;
      wheel.hub.rotation.x = travel / 0.365;
    }
    key.target.position.x = lateral;
    key.position.x = 3.45 + lateral;
    tracer.position.x = lateral + 3.58 + 0.78 * Math.sin(time * 0.618);
    tracer.position.z = 1.7 * Math.cos(time * 0.825);
    rim.position.z = -2.75 + 0.72 * Math.cos(time * 0.464);
    road(travel);
    const angle =
      (0.669 + 0.328 * Math.sin(time * 0.218)) * (1 - t) + t * (Math.PI - steer * 0.096);
    // The side-on orbit must clear the tunnel wall. A wider lens preserves
    // the silhouette while moving closer, then opens onto the straightaway.
    const radius = Math.min(
      8.05 + 0.83 * t,
      (6.22 - lateral * Math.sign(Math.sin(angle))) / Math.max(0.001, Math.abs(Math.sin(angle))),
    );
    camera.fov =
      (Math.atan((1.646 + 0.936 * t * t + 0.251 * Math.sin(t * Math.PI)) / radius) * 360) / Math.PI;
    camera.updateProjectionMatrix();
    camera.position.set(
      lateral + radius * Math.sin(angle),
      1.51 + 0.187 * Math.sin(time * 0.613) * (1 - t) + t * 1.17,
      radius * Math.cos(angle),
    );
    camera.lookAt(lateral, 0.58 + 0.105 * t, 0.14 * Math.cos(angle) + 3.55 * t * t * t);
  };
});
