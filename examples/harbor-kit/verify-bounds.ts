import { assets, measure } from './index';
for (const kind of ['sedan', 'truck', 'coupe'] as const) {
  const car = assets[kind]();
  let width = 0,
    length = 0;
  for (const direction of [-1, 0, 1])
    for (const turn of [-1, 0, 1])
      for (const braking of [true, false]) {
        car.root.rotation.y = direction * (kind === 'coupe' ? 0.12 : 0.134);
        car.update(
          1.7,
          braking,
          turn * (kind === 'coupe' ? 0.3 : 0.134),
          0.02 * direction,
          braking ? 0.029 : -0.014,
        );
        const b = measure(car.root);
        width = Math.max(width, b.max.x, -b.min.x);
        length = Math.max(length, b.max.z, -b.min.z);
      }
  console.log(kind, width, length, car.bounds);
  if (!(width <= car.bounds.halfWidth && length <= car.bounds.halfLength))
    throw Error(kind + ' outside collision bounds');
}
