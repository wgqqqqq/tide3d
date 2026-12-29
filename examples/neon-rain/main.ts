import * as T from '@tide3d/three';
import { showcase, wetMirror } from '../showcase/runtime';
import { buildStreet, traffic, showers } from './street';

showcase('night', (scene, camera) => {
  scene.background = new T.Color(0x20476b);
  scene.fog = new T.FogExp2(0x193965, 0.026);
  camera.fov = 56;
  camera.updateProjectionMatrix();
  const light = new T.DirectionalLight(0x82baff, 1.6);
  light.position.set(8, 19, 6);
  light.target.position.set(0, 0, -8);
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  Object.assign(light.shadow.camera, {
    left: -13,
    right: 13,
    top: 13,
    bottom: -13,
    near: 1,
    far: 58,
  });
  light.shadow.camera.updateProjectionMatrix();
  light.shadow.bias = -0.00035;
  light.shadow.normalBias = 0.022;
  const pink = new T.PointLight(0xff1d61, 58, 13, 2),
    cyan = new T.PointLight(0x18caff, 66, 13, 2);
  pink.position.set(-4.3, 2.5, 0.7);
  cyan.position.set(4.31, 2.5, -0.73);
  scene.add(light, light.target, new T.HemisphereLight(0x89c5ff, 0x523177, 0.85), pink, cyan);
  buildStreet(scene);
  const drive = traffic(scene),
    rain = showers(scene);
  wetMirror(scene, 0.022, 9.77, 75, 0, -24, 0.42);
  let t = 0,
    x = 0,
    z = 9.35,
    yaw = 0;
  return (dt, keys) => {
    const key = (id: string) => (keys.has(id) ? 1 : 0);
    t += dt;
    const pace = dt * (keys.has('ShiftLeft') ? 5 : 1.74);
    x = T.MathUtils.clamp(x + pace * (key('KeyD') - key('KeyA')), -4.52, 4.52);
    z = T.MathUtils.clamp(z + pace * (key('KeyS') - key('KeyW')), -28, 10.55);
    yaw = T.MathUtils.clamp(yaw + dt * (key('ArrowLeft') - key('ArrowRight')), -1.2, 1.2);
    if (keys.has('KeyR')) {
      x = 0;
      z = 9.35;
      yaw = t = 0;
    }
    drive(t);
    rain(t, z);
    camera.position.set(x, 1.76, z);
    camera.lookAt(x - 20 * Math.sin(yaw), 3.74, z - 20 * Math.cos(yaw));
  };
});
