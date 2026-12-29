import * as T from '@tide3d/three';
import { Bloom } from '@tide3d/engine';

type Tick = (dt: number, keys: ReadonlySet<string>) => void;

export function launch(build: (scene: T.Scene, camera: T.PerspectiveCamera) => Tick) {
  const host = (globalThis as { __tideHost?: { game?: boolean } }).__tideHost;
  if (host) host.game = true;
  const renderer = new T.WebGLRenderer({ antialias: true });
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(57, 1.6, 0.1, 1500);
  const bloom = new Bloom({ threshold: 1, strength: 0.7, samples: 4 });
  const update = build(scene, camera);
  const keys = new Set<string>();
  const resize = () => {
    const w = Math.max(1, Math.min(innerWidth, Math.floor(innerHeight * 1.6)));
    renderer.setSize(w, Math.round(w / 1.6));
  };
  resize();
  document.body.appendChild(renderer.domElement);
  addEventListener('resize', resize);
  addEventListener('keydown', (e) => {
    if (!e.repeat && e.code === 'KeyB') bloom.enabled = !bloom.enabled;
    keys.add(e.code);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  const draw = () => bloom.render(renderer, scene, camera);
  let last = 0,
    acc = 0;
  renderer.setAnimationLoop((ms: number) => {
    acc += last ? Math.min(0.1, (ms - last) / 1000) : 1 / 60;
    last = ms;
    while (acc >= 1 / 60) {
      update(1 / 60, keys);
      acc -= 1 / 60;
    }
    draw();
  });
}
