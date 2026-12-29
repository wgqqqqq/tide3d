import * as T from '@tide3d/three';
import { showcase, wetMirror } from '../showcase/runtime';
import { materials } from './surfaces';
import { forest, height } from './forest';
import { halos } from './glow';
import { sanctuary } from './sanctuary';

showcase('forest', (scene, camera) => {
  scene.environmentIntensity = 0.14;
  scene.environmentRotation.y = 1.44;
  scene.background = new T.Color(0x52958e);
  scene.fog = new T.FogExp2(0x469698, 0.029);
  const sun = new T.DirectionalLight(0xffdf98, 2.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    left: -18,
    right: 18,
    top: 18,
    bottom: -18,
    near: 1,
    far: 80,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.00045;
  sun.shadow.normalBias = 0.028;
  scene.add(sun, sun.target, new T.HemisphereLight(0xb4deff, 0x647484, 0.65));
  camera.fov = 49;
  camera.updateProjectionMatrix();

  const kit = materials();
  const stream = forest(scene, kit),
    animate = sanctuary(scene, kit),
    light = halos(scene);
  const pool = new T.Mesh(
    new T.PlaneGeometry(9.5, 13).rotateX(-Math.PI / 2),
    new T.MeshStandardMaterial({ color: 0x10565c, roughness: 0.22, metalness: 0.48 }),
  );
  pool.position.set(0, 0.025, 3.35);
  pool.receiveShadow = true;
  scene.add(pool);
  wetMirror(scene, 0.038, 9.5, 13, 0, 3.35, 0.46);
  let time = 0,
    x = 0,
    z = 13.9,
    yaw = 0,
    pitch = 0.091;
  const aim = new T.Vector3();
  let foot = height(x, z);
  return (dt, keys) => {
    const pressed = (code: string) => Number(keys.has(code));
    time += dt;
    yaw += (pressed('ArrowRight') - pressed('ArrowLeft')) * dt * 1.35;
    pitch = T.MathUtils.clamp(
      pitch + (pressed('ArrowUp') - pressed('ArrowDown')) * dt * 0.8,
      -0.9,
      1,
    );
    const forward = pressed('KeyW') - pressed('KeyS'),
      right = pressed('KeyD') - pressed('KeyA');
    const step = (dt * (keys.has('ShiftLeft') ? 7 : 3.2)) / Math.max(1, Math.hypot(forward, right));
    const c = Math.cos(yaw),
      s = Math.sin(yaw);
    x += (forward * s + right * c) * step;
    z += (right * s - forward * c) * step;
    if (keys.has('KeyR')) {
      x = 0;
      z = 13.9;
      time = 0;
      yaw = 0;
      pitch = 0.091;
      foot = height(x, z);
    }
    stream(x, z);
    const bridge = Math.abs(x) < 1.42 && z > -8.6 && z < 12.95;
    const terrace = Math.abs(x) < 5.6 && z < -2 && z > -8;
    const floor = terrace
      ? 1.2
      : bridge
        ? 0.32 + Math.min(1, Math.max(0, (2 - z) / 4)) * 0.88
        : Math.max(height(x, z), 0.05);
    foot += (floor - foot) * (1 - Math.exp(-dt * 13));
    const y = foot + 1.86 + 0.025 * Math.sin(time * 1.1);
    camera.position.set(x, y, z);
    camera.lookAt(aim.set(x + Math.sin(yaw), y + Math.tan(pitch), z - Math.cos(yaw)));
    // The keeper crystal rises clear of the explorer as the arch is crossed.
    const distance = Math.hypot(x, z + 4);
    const aperture = T.MathUtils.smoothstep(5 - distance, 0, 3);
    animate(time, aperture);
    light(time, camera, aperture);
    scene.userData.woodland.aperture = aperture;
    sun.target.position.set(x, 0, z - 6);
    sun.position.set(x - 18 + 4 * Math.sin(time * 0.23), 14, z - 14);
  };
});
