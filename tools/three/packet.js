// Optional build-time adapter. A packet contains one view and only data,
// never executable code. Reuse the same validation/packing as the live API.
import { Color, ACESFilmicToneMapping } from 'probe:renderer';
import { SceneSync } from '../../packages/three/scene.js';

export function prepare(scene, camera, renderer) {
  if (new Uint8Array(Uint32Array.of(1).buffer)[0] !== 1) throw Error('Expected little endian');
  const batches = new Map();
  let view, palette;
  const sink = {
    upload(id, vertices, indices, width, height, rgba, image) {
      batches.set(id, { id, vertices, indices, width, height, rgba, image });
    },
    sync(id, slot, parent, transforms, colors) {
      Object.assign(batches.get(id), { slot, parent, transforms, colors });
      return 0;
    },
    render(_w, _h, v, p) {
      view = v;
      palette = p;
      return false;
    },
  };
  new SceneSync().draw(
    sink,
    scene,
    camera,
    renderer.domElement.width,
    renderer.domElement.height,
    renderer.getClearColor(new Color()).getHex(),
    {},
    renderer.shadowMap,
    false,
    renderer.toneMapping === ACESFilmicToneMapping ? renderer.toneMappingExposure : null,
  );
  const parts = ['TIDEGPU1', Uint32Array.of(batches.size)];
  const array = (a) => parts.push(Uint32Array.of(a.length), a);
  const floats = (a) => array(a instanceof Float32Array ? a : Float32Array.from(a));
  floats(view);
  floats(palette);
  for (const b of batches.values()) {
    parts.push(Uint32Array.of(b.id, b.slot, b.width, b.height, b.image));
    array(b.vertices);
    array(b.indices);
    array(b.rgba);
    floats(b.parent);
    floats(b.transforms);
    floats(b.colors);
  }
  return new Blob(parts);
}
