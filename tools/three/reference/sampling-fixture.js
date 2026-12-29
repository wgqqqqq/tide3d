import * as T from 'three';

const kind = globalThis.probeName;
const renderer = new T.WebGLRenderer();
renderer.setSize(640, 400);
document.body.appendChild(renderer.domElement);
const scene = new T.Scene();
const slant = kind.startsWith('slant-');
const camera = slant
  ? new T.PerspectiveCamera(50, 640 / 400, 0.1, 100)
  : new T.OrthographicCamera(-2, 2, 1, -1, 0.1, 8);
camera.position.z = 3;

function cards() {
  const geometry = new T.PlaneGeometry(0.95, 1.7);
  const metalness = [0, 0.5, 1];
  for (let i = 0; i < 4; ++i) {
    const material =
      i === 0
        ? new T.MeshLambertMaterial({ color: 0xc0c0c0 })
        : new T.MeshStandardMaterial({
            color: 0xc0c0c0,
            metalness: metalness[i - 1],
            roughness: 0.48,
          });
    const card = new T.Mesh(geometry, material);
    card.position.x = i - 1.5;
    scene.add(card);
  }
  if (kind === 'hemi') scene.add(new T.HemisphereLight(0xffffff, 0xffffff, 1.35));
  if (kind === 'ambient') scene.add(new T.AmbientLight(0xffffff, 1.35));
  if (kind === 'sun') {
    const sun = new T.DirectionalLight(0xffffff, 1.35);
    sun.position.set(0.4, 0.2, 1);
    scene.add(sun);
  }
}

// The color tests distinguish L0 (red) from any smaller level (green).
// For the oblique plane use a one-texel checker and its linear-light average.
function level(side) {
  const data = new Uint8Array(4 * side * side);
  for (let p = 0; p < side * side; ++p) {
    if (slant) {
      const white = ((p % side) + Math.floor(p / side)) % 2;
      data.fill(side === 64 ? white * 255 : 188, p * 4, p * 4 + 3);
    } else data[p * 4 + Number(side < 64)] = 255;
    data[p * 4 + 3] = 255;
  }
  return { data, width: side, height: side };
}
function plane() {
  const mipmaps = [64, 32, 16, 8, 4, 2, 1].map(level);
  const tex = new T.DataTexture(mipmaps[0].data, 64, 64);
  const chain = !kind.endsWith('-base');
  if (chain) tex.mipmaps = mipmaps;
  if (slant) tex.colorSpace = T.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = chain ? T.NearestMipmapNearestFilter : T.NearestFilter;
  tex.magFilter = T.NearestFilter;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.needsUpdate = true;

  const geometry = slant ? new T.PlaneGeometry(32, 32) : new T.PlaneGeometry(4, 2);
  const uv = geometry.attributes.uv;
  const k = kind.endsWith('-wide') || kind === 'custom-lod' ? 1 : 128;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * k, uv.getY(i) * k);
  const sample = kind === 'custom-lod' ? 'textureLod(sheet,coords,1.0)' : 'texture2D(sheet,coords)';
  const material = kind.startsWith('custom-')
    ? new T.ShaderMaterial({
        uniforms: { sheet: { value: tex } },
        vertexShader:
          'varying vec2 coords;void main(){coords=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader:
          'uniform sampler2D sheet;varying vec2 coords;void main(){gl_FragColor=' + sample + ';}',
      })
    : new T.MeshBasicMaterial({ map: tex });
  const mesh = new T.Mesh(geometry, material);
  if (slant) {
    mesh.rotation.x = -Math.PI / 2;
    camera.position.set(0, 3, 5);
    camera.lookAt(0, 0, 0);
  }
  scene.add(mesh);
}
if (kind.includes('-')) plane();
else cards();

let frames = 0;
renderer.setAnimationLoop(() => {
  renderer.render(scene, camera);
  globalThis.__tideReplayProbe = { frames: ++frames };
});
