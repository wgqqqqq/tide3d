// One PBR sphere, four RGBA samples, eleven independently addressable channels.
// Compare each edit with the identical scene in three.js r188 and both hosts.
import * as T from 'three/webgpu';

const renderer = new T.WebGPURenderer({ antialias: true });
renderer.setSize(640, 400, false);
const scene = new T.Scene();
scene.background = new T.Color(0x182330);
const camera = new T.PerspectiveCamera(32, 1.6, 0.1, 20);
camera.position.z = 4;
const key = new T.DirectionalLight(0xfff4ee, 3);
key.position.set(-2, 2, 3);
const rim = new T.DirectionalLight(0xc9dfff, 5);
rim.position.set(3, 0.5, -2);
scene.add(key, rim);

function pixel(...channels) {
  const map = new T.DataTexture(Uint8Array.from(channels), 1, 1);
  map.needsUpdate = true;
  return map;
}
const layer = pixel(216, 143, 172, 255);
const tint = pixel(245, 124, 72, 193);
tint.colorSpace = T.SRGBColorSpace;
const film = pixel(230, 173, 0, 255);
const grain = pixel(255, 128, 211, 255);

const packed = new T.MeshPhysicalMaterial({
  color: 0x478ba6,
  roughness: 0.8,
  metalness: 0.75,
  roughnessMap: layer,
  metalnessMap: layer,
  clearcoat: 1,
  clearcoatRoughness: 0.45,
  clearcoatMap: layer,
  clearcoatRoughnessMap: layer,
  specularIntensityMap: tint,
  specularColorMap: tint,
  sheen: 1,
  sheenColor: 0xffffff,
  sheenRoughness: 1,
  sheenColorMap: tint,
  sheenRoughnessMap: tint.clone(),
  iridescence: 1,
  iridescenceIOR: 1.65,
  iridescenceThicknessMinimum: 100,
  iridescenceThicknessMaximum: 500,
  iridescenceMap: film,
  iridescenceThicknessMap: film,
  anisotropy: 1,
  anisotropyMap: grain,
});

// Independently fold each constant texel into a material with no maps.
// This catches swapped slots, ignored channels or decoding the alpha as sRGB.
const scalar = new T.MeshPhysicalMaterial({
  color: 0x478ba6,
  roughness: (0.8 * 143) / 255,
  metalness: (0.75 * 172) / 255,
  clearcoat: 216 / 255,
  clearcoatRoughness: (0.45 * 143) / 255,
  specularIntensity: 193 / 255,
  specularColor: 0xf57c48,
  sheen: 1,
  sheenColor: 0xf57c48,
  sheenRoughness: 193 / 255,
  iridescence: 230 / 255,
  iridescenceIOR: 1.65,
  iridescenceThicknessMaximum: 100 + (400 * 173) / 255,
  anisotropy: 211 / 255,
  anisotropyRotation: Math.atan2(1, 255),
});
const orb = new T.Mesh(new T.SphereGeometry(1, 96, 64), packed);
scene.add(orb);

function draw(mode) {
  orb.material = mode === 'scalar' ? scalar : packed;
  packed.clearcoat = mode === 'clearcoat' ? 0 : 1;
  packed.sheen = mode === 'sheen' ? 0 : 1;
  packed.iridescence = mode === 'film' ? 0 : 1;
  packed.anisotropyRotation = mode === 'rotation' ? Math.PI / 2 : 0;
  renderer.render(scene, camera);
}
globalThis.surfaceCase = { renderer, draw };
