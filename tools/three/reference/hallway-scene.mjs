// Space Ship Hallway by yeeyeeman (https://skfb.ly/6SqUF), CC BY 4.0
// https://creativecommons.org/licenses/by/4.0/ — Recentered as in three.js's
// webgpu_postprocessing_lensflare.html, with a different light rig and cameras.
// The GLB is local to the pinned three.js checkout. Keep all glTF materials.
export const settings = {
  width: 1280,
  height: 800,
  camera: { fov: 64, near: 0.1, far: 100 },
  views: {
    full: { eye: [0, -0.95, 9.2], target: [0, -0.65, -3] },
    oblique: { eye: [-2.45, -1.9, 7.7], target: [1.25, -0.35, -3] },
  },
  lights: [
    [0x9fe8ff, 12, -1.8, 1.1, 4.1],
    [0x5dcaff, 10, 2.4, 0.75, 1],
    [0xff9964, 19, 0.6, 0.75, -5.2],
    [0x609aff, 15, -0.4, -0.8, -10.1],
  ],
  environmentIntensity: 0.15,
  background: 0x101824,
  exposure: 1,
  ao: { radius: 0.85, scale: 1, thickness: 1 },
  ssr: {
    quality: 0.5,
    maxDistance: 12,
    thickness: 0.1,
    intensity: 1,
    blurQuality: 2,
    binaryRefine: true,
  },
  bloom: { strength: 0.18, radius: 0.45, threshold: 0.75 },
};
export const shots = ['full', 'no-ssr', 'no-ao', 'no-bloom', 'plain', 'oblique', 'restored'];

// One continuous camera path. All hosts visit exactly the same 120 positions.
// Different starting phases allow comparing three of them outside the timer.
export const orbit = { period: 120, angle: 0.18, rise: 0.5 };
export function moveCamera(camera, frame) {
  const { eye, target } = settings.views.full;
  const t = (2 * Math.PI * (frame % orbit.period)) / orbit.period;
  const a = orbit.angle * Math.sin(t);
  const z = eye[2] - target[2];
  camera.position.set(
    target[0] + z * Math.sin(a),
    eye[1] + orbit.rise * Math.cos(t),
    target[2] + z * Math.cos(a),
  );
  camera.lookAt(...target);
}

export async function makeHallway(T, GLTFLoader, bytes, environment) {
  const {
    width,
    height,
    camera: { fov, near, far },
  } = settings;
  const renderer = new T.WebGPURenderer({ antialias: false });
  renderer.setSize(width, height);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = settings.exposure;
  document.body.appendChild(renderer.domElement);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(fov, width / height, near, far);
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  const object = gltf.scene;
  object.position.sub(new T.Box3().setFromObject(object).getCenter(new T.Vector3()));
  scene.add(object);
  const materials = [];
  object.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (!m.isMeshStandardMaterial || !o.geometry.attributes.normal)
      throw Error('Missing PBR inputs');
    materials.push({
      name: m.name,
      triangles: o.geometry.index.count / 3,
      color: m.color.toArray(),
      metalness: m.metalness,
      roughness: m.roughness,
      emissive: m.emissive.toArray(),
      transparent: m.transparent,
      opacity: m.opacity,
      side: m.side,
    });
  });
  const env = new T.DataTexture(
    new Uint16Array(environment),
    256,
    128,
    T.RGBAFormat,
    T.HalfFloatType,
  );
  env.mapping = T.EquirectangularReflectionMapping;
  env.colorSpace = T.LinearSRGBColorSpace;
  env.flipY = true;
  env.minFilter = env.magFilter = T.LinearFilter;
  env.needsUpdate = true;
  scene.environment = env;
  scene.environmentIntensity = settings.environmentIntensity;
  scene.background = new T.Color(settings.background);
  for (const [color, intensity, x, y, z] of settings.lights) {
    const light = new T.PointLight(color, intensity, 10, 2);
    light.position.set(x, y, z);
    scene.add(light);
  }
  function prepare(shot, reflection) {
    const { eye, target } = settings.views[shot] ?? settings.views.full;
    camera.position.set(...eye);
    camera.lookAt(...target);
    const on = (effect) => shot !== 'plain' && shot !== 'no-' + effect;
    const { ssr } = settings;
    reflection.maxDistance.value = ssr.maxDistance;
    reflection.quality.value = ssr.quality;
    reflection.thickness.value = ssr.thickness;
    reflection.intensity.value = on('ssr') ? ssr.intensity : 0;
    reflection.binaryRefine = ssr.binaryRefine;
    reflection.blurQuality = ssr.blurQuality;
    return {
      view: { eye: camera.position.toArray(), orientation: camera.quaternion.toArray() },
      enableAO: on('ao'),
      enableBloom: on('bloom'),
    };
  }
  return { renderer, scene, camera, materials, prepare };
}
