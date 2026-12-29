import * as T from '@tide3d/three';
import { launch } from './runtime';
import { glider } from './glider';
import { habitats } from './habitats';
import { sky } from './sky';
import { runway } from './runway';

launch((scene, camera) => {
  scene.background = new T.Color(0x292553);
  scene.fog = new T.FogExp2(0xb77584, 0.007);
  const sun = new T.DirectionalLight(0xffb979, 3.8);
  sun.position.set(-6, 4, -10);
  const fill = new T.AmbientLight(0x93d6ff, 1.25);
  scene.add(sun, fill, new T.HemisphereLight(0xffecff, 0x9388e0, 1.5));

  const clock = { value: 0 },
    dome = sky(scene, clock);
  const world = habitats(scene, clock);
  const { ship, jetPower, progress } = glider(scene);
  const step = runway(scene);
  const p = new T.Vector3(),
    target = new T.Vector3();
  let yaw = 0,
    throttle = 0,
    bank = 0;
  const stats = (scene.userData.flight = {
    x: 0,
    y: 0,
    z: 0,
    live: 0,
    loaded: 0,
    retired: 0,
    collected: 0,
  });
  return (dt, keys) => {
    const key = (name: string) => Number(keys.has(name));
    const steer = key('ArrowLeft') - key('ArrowRight');
    const altitude = key('ArrowUp') - key('ArrowDown');
    const move = key('KeyW') - key('KeyS');
    const strafe = key('KeyD') - key('KeyA');
    const gain = keys.has('ShiftLeft') ? 2.7 : 1;
    yaw += steer * dt * 1.38;
    const s = Math.sin(yaw),
      c = Math.cos(yaw);
    throttle += (move * gain - throttle) * (1 - Math.exp(-dt * 6));
    bank += (steer * 0.4 - strafe * 0.28 - bank) * (1 - Math.exp(-dt * 6));
    p.x += dt * (strafe * gain * 9 * c - throttle * 11 * s);
    p.z -= dt * (strafe * gain * 9 * s + throttle * 11 * c);
    p.y = T.MathUtils.clamp(p.y + altitude * dt * gain * 7, -3, 45);
    clock.value += dt;
    if (keys.has('KeyR')) {
      yaw = throttle = bank = clock.value = 0;
      p.set(0, 0, 0);
    }
    world.update(p.x, p.z);
    const collected = step(clock.value, p);
    progress(collected);
    const bob = 0.08 * Math.sin(clock.value * 2);
    ship.position.copy(p);
    ship.position.y += bob;
    ship.rotation.set(0.04 + altitude * 0.12, yaw, bank, 'YXZ');
    jetPower(clock.value, Math.abs(throttle));
    camera.position.set(
      p.x + Math.sin(yaw) * 9.8,
      p.y + 3.61 + bob * 0.32,
      p.z + Math.cos(yaw) * 9.8,
    );
    target.set(p.x - Math.sin(yaw) * 24, p.y + 2.76 + altitude * 2, p.z - Math.cos(yaw) * 24);
    camera.lookAt(target);
    camera.rotateZ(bank * 0.19);
    dome.position.copy(camera.position);
    Object.assign(stats, world.stats, { x: p.x, y: p.y, z: p.z, collected });
  };
});
