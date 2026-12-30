import * as T from '@tide3d/three';
import { Bloom, Game, levels, ui, GamePanel, SkyDome } from '@tide3d/engine';
import { shrine } from './shrine';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(36, 1.6, 0.1, 80);
camera.position.set(0, 2.55, 11.75);
camera.lookAt(0, 2.05, 0);
scene.background = new T.Color(0x172043);
const moon = shrine(scene);
const game = new Game({
  systems: [levels, ui],
  scene,
  camera,
  panelInput: true,
  keys: { KeyB: 'bloom', KeyF: 'fog', KeyN: 'night', KeyC: 'view', KeyT: 'exposure' },
});
game.levels.add('water', (level) => {
  const sky = level.own(new SkyDome(scene, camera, { zenith: 0x211460, horizon: 0xf8845e }));
  const mist = new T.FogExp2(0xdc787c, 0.036);
  scene.fog = mist;
  const bloom = level.own(new Bloom({ threshold: 0.63, radius: 1.35, strength: 1.15 }));
  game.postProcess = bloom;
  const stops = [null, 1, 0.55, 1.5] as const;
  let preset = 0;
  let night = false,
    side = false;
  const head = new GamePanel(1120, 69),
    bar = new GamePanel(1120, 58);
  level.mount(head, { anchor: 'top', margin: 0.047, width: 0.9 });
  level.mount(bar, { anchor: 'bottom', margin: 0.05, width: 0.9 });
  const ink = 0x191932,
    gold = 0xffd08a,
    pearl = 0xfff4d8;
  function paint() {
    head
      .clear()
      .rect(0, 0, 6, 68, gold)
      .text('TORII', 23, 0, { scale: 5, color: pearl, italic: true })
      .text('LANTERN TIDE', 23, 50, { scale: 2, color: gold })
      .text(night ? 'MIDNIGHT' : 'SUNSET', 1120, 0, { scale: 4, color: pearl, align: 'right' })
      .text(bloom.enabled ? 'BLOOM   /   ON' : 'BLOOM   /   OFF', 1120, 49, {
        scale: 2,
        color: gold,
        align: 'right',
      });
    bar.clear();
    const exposure = stops[preset];
    head.button('exposure', 418, 5, 287, 58, {
      label: exposure === null ? 'T  ACES OFF' : 'T  ACES ' + exposure.toFixed(2),
      scale: 3,
      color: ink,
      background: exposure === null ? pearl : gold,
    });
    const buttons = [
      ['bloom', 'B  BLOOM', bloom.enabled],
      ['fog', 'F  MIST', !!scene.fog],
      ['night', 'N  NIGHT', night],
      ['view', 'C  VIEW', side],
      ['jump', 'SPACE  WIDE', bloom.radius > 2],
    ] as const;
    buttons.forEach(([id, label, active], i) =>
      bar.button(id, 225 * i, 0, 216, 58, {
        label,
        scale: 3,
        background: active ? gold : ink,
        color: active ? ink : pearl,
      }),
    );
  }
  level.onInput('exposure', () => {
    const renderer = game.renderer;
    if (!renderer) return;
    preset = (preset + 1) % stops.length;
    const exposure = stops[preset];
    renderer.toneMapping = exposure === null ? T.NoToneMapping : T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = exposure ?? 1;
    paint();
  });
  level.onInput('bloom', () => {
    bloom.enabled = !bloom.enabled;
    paint();
  });
  level.onInput('fog', () => {
    scene.fog = scene.fog ? null : mist;
    paint();
  });
  level.onInput('night', () => {
    night = !night;
    if (night) sky.setColors(0x050829, 0x584d9d);
    else sky.setColors(0x211460, 0xf8845e);
    mist.color.setHex(night ? 0x434580 : 0xdc787c);
    moon.visible = !night;
    paint();
  });
  level.onInput('view', () => {
    side = !side;
    camera.position.x = side ? 3.6 : 0;
    camera.lookAt(0, 2.05, 0);
    sky.update(camera);
    paint();
  });
  level.onInput('jump', () => {
    bloom.radius = bloom.radius > 2 ? 1.35 : 2.5;
    paint();
  });
  level.onLeave(() => {
    scene.fog = null;
    if (game.renderer && preset !== 0) {
      game.renderer.toneMapping = T.NoToneMapping;
      game.renderer.toneMappingExposure = 1;
    }
  });
  level.inspect('lab', () => ({
    exposure:
      game.renderer?.toneMapping === T.ACESFilmicToneMapping
        ? game.renderer.toneMappingExposure
        : null,
    bloom: bloom.enabled,
    fog: !!scene.fog,
    night,
    side,
    radius: bloom.radius,
    gap: sky.mesh.position.distanceTo(camera.position),
  }));
  paint();
});
game.levels.go('water');
game.start();
