import { Bloom } from '@tide3d/engine';
import { addSettlement } from '@tide3d/engine/kits';
import { setup, shift, population } from '../industry/shift';
import { landscape } from './landscape';
import { recipe } from './rules';

const { game, scene, camera } = setup('canyon.outpost', 52);
const pass = new Bloom({ strength: 0.45, threshold: 0.94 });
game.postProcess = pass;

game.levels.add('canyon', (level) => {
  const plant = addSettlement(level, 'battery', { ...recipe, population, seed: 4207 });
  const canyon = level.own(landscape(scene));
  shift(level, game, plant, pass.overlayRoot, {
    title: 'SOL / 04',
    source: 'COPPER MINE',
    storm: 'DUST',
    input: 'ORE',
    product: 'CELLS',
    controls: '',
    fee: recipe.hireCost!,
    freight: recipe.freight!,
    target: 18,
    depot: [7, 0.87, 1.9],
    origin: [-5.4, 0.87, 1.8],
    draw(s, away) {
      if (away) {
        camera.position.set(-13, 6, 10);
        camera.lookAt(-5, 1.5, 0);
      } else {
        camera.position.set(14, 11, 21);
        camera.lookAt(0, 1, 0);
      }
      canyon.update(
        s.tick,
        s.blocked,
        s.hired,
        s.stalled,
        s.inTransit
          ? {
              progress: s.elapsed / s.duration,
              alternate: s.bypass,
            }
          : null,
      );
    },
  });
});
game.load();
game.levels.go('canyon');
game.start();
