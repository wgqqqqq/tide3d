import * as T from '@tide3d/three';
import { Panels, finish as finishMaterial, patch, lamp } from '../apex-drive/surface';
import { coupe } from '../apex-drive/coupe';
import { contact, stencil } from './markings';
import { dimensions } from './bounds.mjs';
export function sportsCar(color = 0xf04317) {
  const car = coupe();
  car.chassis.add(contact());
  const plates = new T.Mesh(
    new T.PlaneGeometry(0.52, 0.131),
    stencil('TIDE-07', 0xffecd7, 0x071423),
  );
  plates.position.set(0, 0.54, -2.254);
  plates.rotation.y = Math.PI;
  car.body.add(plates);
  const trim = new Panels();
  const carbon = finishMaterial(0x181f27, 0.69, 0.32);
  const satin = finishMaterial(0x617582, 0.72, 0.35);
  trim.box(carbon, [0, 0.53, -2.208], [0.59, 0.172, 0.087]);
  for (const side of [-1, 1]) {
    trim.box(carbon, [side * 0.47, 0.857, -2.035], [0.046, 0.199, 0.172], [-0.32, 0, 0]);
    trim.box(satin, [side * 0.47, 0.855, -2.104], [0.027, 0.159, 0.069], [-0.32, 0, 0]);
    trim.box(carbon, [side * 0.864, 0.964, -2.025], [0.031, 0.127, 0.281], [-0.1, 0, 0]);
    for (let i = 0; i < 6; i++) {
      const x = 0.352 + i * 0.078;
      trim.box(
        satin,
        [side * x, 0.451, -2.199 + 0.181 * x * x],
        [0.019, 0.14, 0.027],
        [0, 0, -side * 0.48],
      );
    }
    trim.box(satin, [side * 0.213, 0.31, -2.232], [0.396, 0.016, 0.014], [0, side * -0.082, 0]);
  }
  trim.add(
    carbon,
    patch(30, 6, (u, v) => {
      const w = u * 2 - 1;
      return [
        w * 0.881,
        0.931 + 0.038 * w * w + 0.04 * (1 - v) ** 2,
        -2.249 + 0.077 * w * w + 0.313 * v,
      ];
    }),
  );
  trim.box(carbon, [0, 0.938, -2.223], [1.46, 0.064, 0.057]);
  car.body.add(trim.group());
  const brakeLamp = new T.Mesh(new T.BoxGeometry(0.651, 0.038, 0.042), lamp(0xff1308, 5.4));
  brakeLamp.position.set(0, 0.94, -2.243);
  car.body.add(brakeLamp);
  car.paint.color.setHex(color);
  brakeLamp.visible = false;
  const root = new T.Group();
  car.chassis.rotation.y = Math.PI;
  root.add(car.chassis);
  function update(distance: number, braking = false, steering = 0, roll = 0, pitch = 0) {
    car.body.rotation.z = roll;
    car.body.rotation.x = pitch;
    brakeLamp.visible = braking;
    for (const wheel of car.wheels) {
      wheel.hub.rotation.x = distance / 0.365;
      wheel.carrier.rotation.y = wheel.z > 0 ? -steering : 0;
    }
  }
  return { root, paint: car.paint, update, bounds: dimensions.coupe };
}
