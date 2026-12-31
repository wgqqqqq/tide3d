// Fixed input shared by the Tide3D HDR chain and the upstream GTAONode control.
export const width = 640,
  height = 400;
export const gtao = { radius: 1, scale: 1, thickness: 1 };
export const contact = [452, 280, 48, 8],
  openFloor = [540, 345, 48, 10];

export function makeHdrScene(T) {
  const renderer = new T.WebGPURenderer();
  renderer.setSize(width, height);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.65;
  document.body.appendChild(renderer.domElement);
  const scene = new T.Scene();
  scene.background = new T.Color(0x08121d);
  const camera = new T.PerspectiveCamera(55, 1.6, 0.1, 50);
  camera.position.set(0, 2.5, 5);
  camera.lookAt(0, 1, 0);
  scene.add(new T.AmbientLight(0xffffff, 1.4));

  // A bright panel over a metal reflector. The diffuse floor on the right
  // has a contact edge and a flat control region under identical lighting.
  function place(geometry, material, x, y, z) {
    const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial(material));
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  }
  const metal = { color: 0xbecdeb, metalness: 1, roughness: 0.12 };
  place(new T.PlaneGeometry(36, 36), metal, 0, 0, 0).rotation.x = -Math.PI / 2;
  place(
    new T.PlaneGeometry(1.5, 1.4),
    { color: 0, emissive: 0x80ccff, emissiveIntensity: 7, roughness: 0.72 },
    0,
    1.05,
    0,
  );
  const matte = { color: 0xdde3ef, roughness: 0.8 };
  place(new T.PlaneGeometry(6, 36), matte, 4, 0.01, 0).rotation.x = -Math.PI / 2;
  place(new T.BoxGeometry(0.9, 1, 0.8), { color: 0x425778 }, 2.1, 0.51, 0);

  return { renderer, scene, camera };
}

// Mean change in one channel over a rectangle in the fixed camera projection.
export function delta(a, b, channel, x, y, w, h) {
  let total = 0;
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) {
      const offset = (row * width + col) * 4 + channel;
      total += a[offset] - b[offset];
    }
  }
  return +(total / (w * h)).toFixed(3);
}
