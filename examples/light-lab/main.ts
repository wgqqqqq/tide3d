import * as T from '@tide3d/three';
import { ColorGrade, Game, levels, ui, GamePanel, ParticleEmitter, StudioLighting } from '@tide3d/engine';
import { orrery } from './orrery';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(37, 1.6, 0.08, 60);
camera.position.set(0, 5.5, 10);
camera.lookAt(0, 1.34, 0);
const game = new Game({ systems: [levels, ui], scene, camera, panelInput: true, keys: { KeyS: 'shadow', KeyM: 'mono' } });
orrery(scene);
const ink = 0x0b2036,
  mint = 0x73f7e2,
  gold = 0xffbf66;
const header = new GamePanel(1160, 88),
  bar = new GamePanel(1160, 64);
game.ui.mount(header, { anchor: 'top', width: 0.906, margin: 0.055 });
game.ui.mount(bar, { anchor: 'bottom', width: 0.906, margin: 0.062 });
function paint(shadow: boolean, probe: boolean, mono: boolean, sparks: boolean, off = false) {
  header
    .clear()
    .rect(0, 0, 7, 85, gold)
    .text('ORRERY', 30, 0, { scale: 6, italic: true })
    .text('LIGHT LAB    /    01', 30, 62, { scale: 3, color: mint })
    .button('restart', 878, 0, 282, 62, {
      label: off ? 'R  RESTORE' : 'R  UNLOAD',
      background: ink,
      color: gold,
      scale: 3,
    });
  bar.clear();
  if (off) {
    bar.text('LIGHTS AND EFFECTS UNLOADED', 580, 14, { scale: 4, align: 'center', color: mint });
    return;
  }
  const keys = [
    ['shadow', 'S  SHADOW', shadow],
    ['interact', 'E  PROBE', probe],
    ['mono', 'M  MONO', mono],
    ['jump', 'SPACE  FLARE', sparks],
  ] as const;
  keys.forEach(([action, label, enabled], i) =>
    bar.button(action, i * 275, 0, i === 3 ? 335 : 262, 64, {
      label,
      scale: 3,
      background: enabled ? (i === 3 ? gold : mint) : ink,
      color: enabled ? ink : mint,
    }),
  );
}
game.levels.add('exhibit', (level) => {
  const light = level.own(new StudioLighting(scene, { radius: 6 }));
  const mono = level.own(new ColorGrade({ saturation: 0, vignette: 0.46 }));
  mono.enabled = false;
  game.postProcess = mono;
  const sparks = level.own(
    new ParticleEmitter(level.root, {
      capacity: 240,
      color: 0xffbd48,
      speed: 4.7,
      gravity: -3,
      lifetime: 1.25,
      size: 0.095,
    }),
  );
  sparks.position.set(0, 2.25, 0);
  const refresh = () =>
    paint(light.sun.castShadow, light.environmentEnabled, mono.enabled, sparks.rate > 0);
  level.onInput('shadow', () => {
    light.sun.castShadow = !light.sun.castShadow;
    refresh();
  });
  level.onInput('interact', () => {
    light.environmentEnabled = !light.environmentEnabled;
    refresh();
  });
  level.onInput('mono', () => {
    mono.enabled = !mono.enabled;
    refresh();
  });
  level.onInput('jump', () => {
    if (!sparks.rate) {
      sparks.burst(sparks.position, 160);
      sparks.rate = 60;
    } else sparks.rate = 0;
    refresh();
  });
  level.onTick(({ delta }) => sparks.update(delta));
  level.inspect('lab', () => ({
    loaded: true,
    shadow: light.sun.castShadow,
    mono: mono.enabled,
    count: sparks.count,
    rate: sparks.rate,
  }));
  level.onInput('restart', () => game.levels.go('off'));
  refresh();
});
game.levels.add('off', (level) => {
  level.inspect('lab', () => ({ loaded: false }));
  level.onInput('restart', () => game.levels.go('exhibit'));
  paint(false, false, false, false, true);
});
game.levels.go('exhibit');
game.start();
