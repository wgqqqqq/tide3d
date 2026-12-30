// Compile-only examples. An unused @ts-expect-error makes SDK checks fail.
import { Game, levels, physics, ui, type GameOptions } from '@tide3d/engine';
import { Group, Scene, PerspectiveCamera } from '@tide3d/three';

const options: GameOptions = { scene: new Scene(), camera: new PerspectiveCamera() };
const core = new Game(options);
core.onTick(() => {});
// @ts-expect-error Omitting systems cannot grant all of them.
core.physics;
// @ts-expect-error Panel hit testing requires the UI plugin.
new Game({ ...options, panelInput: true });
// @ts-expect-error Explicit type parameters cannot install missing systems.
new Game<'physics'>(options);

const world = new Game({ ...options, systems: [levels] });
const node = new Group();
world.levels.add('empty', level => {
  level.register('marker', node);
  // @ts-expect-error This game did not install physics.
  level.kinematic(node);
  // @ts-expect-error This game did not install audio.
  level.sound('switch', new Uint8Array());
  level.use('marker', scope => {
    scope.add(node);
    // @ts-expect-error Component scope inherits the same system set.
    scope.body(node, { type: 'static' });
  });
});

const game = new Game({ ...options, systems: [levels, physics, ui], panelInput: true });
game.levels.add('floor', level => {
  level.use('marker', scope => {
    scope.add(node);
    scope.body(node, { type: 'static', size: [1, 1, 1] });
  });
});
const show = (uiGame: Game<'ui'>) => uiGame.ui.remove('hint');
show(game);
// @ts-expect-error Adding UI and physics must not silently grant models.
game.loadScene;
