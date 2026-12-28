// This module loads only one runtime on a benchmark page.
export async function openScene(canvas, name, engine) {
  if (engine === 'js') return (await import('./' + name + '.js')).create(canvas);
  const { default: init, createComparison } = await import('./tide3d.js');
  const wasm = await init();
  let width = 0,
    height = 0,
    pixels = new Uint8Array();
  const url = { geometry_cube: 'crate.gif', instancing_dynamic: 'edge3.jpg' }[name];
  if (url) {
    const img = new Image();
    img.src = url;
    await img.decode();
    width = img.naturalWidth;
    height = img.naturalHeight;
    const ctx = new OffscreenCanvas(width, height).getContext('2d');
    ctx.drawImage(img, 0, 0);
    pixels = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
  }
  const host = await createComparison(canvas, name, width, height, pixels);
  return {
    frame: host.frame.bind(host),
    stats() {
      const [instances, draws, bytes, driven] = host.stats();
      return { instances, draws, bytes, driven, wasmBytes: wasm.memory.buffer.byteLength };
    },
  };
}

// A repeatable mouse path through both the interior and the empty corners.
export function input(name, tick) {
  if (name !== 'instancing_raycast') return [tick, 1, 1, 0, 0];
  const a = ((tick - 240) * Math.PI) / 90;
  return [tick, 0.53 * Math.sin(a), 0.65 * Math.sin(2 * a), 0, 0];
}
export const labels = {
  geometry_cube: '贴图立方体',
  instancing_dynamic: '动态方阵',
  instancing_raycast: '实例拾取',
};
