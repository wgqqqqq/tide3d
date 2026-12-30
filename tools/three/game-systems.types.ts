// Compile-only examples. An unused @ts-expect-error makes SDK checks fail.
import { Game, levels, physics, ui, type GameOptions } from '@tide3d/engine';
import { Group, Scene, PerspectiveCamera, InstancedMesh, TransformBatch } from '@tide3d/three';

// Presets live behind the public kits entry. They inherit their host's systems.
import { addSettlement, addThirdPerson, type SettlementStats } from '@tide3d/engine/kits';
// @ts-expect-error No forwarding of optional gameplay through the core.
import { addTrade } from '@tide3d/engine';
// @ts-expect-error No forwarding of optional types either.
import type { RPGOptions } from '@tide3d/engine';
// @ts-expect-error Systems must come from the core.
import { physics as kitPhysics } from '@tide3d/engine/kits';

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
world.levels.add('empty', (level) => {
  level.register('marker', node);
  // @ts-expect-error This game did not install physics.
  level.kinematic(node);
  // @ts-expect-error This game did not install audio.
  level.sound('switch', new Uint8Array());
  level.use('marker', (scope) => {
    scope.add(node);
    // @ts-expect-error Component scope inherits the same system set.
    scope.body(node, { type: 'static' });
  });
});

const game = new Game({ ...options, systems: [levels, physics, ui], panelInput: true });
game.levels.add('floor', (level) => {
  level.use('marker', (scope) => {
    scope.add(node);
    scope.body(node, { type: 'static', size: [1, 1, 1] });
  });
});
const show = (uiGame: Game<'ui'>) => uiGame.ui.remove('hint');
show(game);
// @ts-expect-error Adding UI and physics must not silently grant models.
game.loadScene;

world.levels.add('harbor', (level) => {
  addSettlement(level, 'pier', { population: 12 });
  // @ts-expect-error A kit does not install the physics system.
  addThirdPerson(level, game.physics.character(node));
});
const stats: SettlementStats | undefined = world.snapshot().settlements?.pier;

declare const mesh: InstancedMesh;
const orbit = new TransformBatch(({ time, attribute }) => {
  const theta = time.add(attribute('phase'));
  return { position: [theta.cos(), 0, theta.sin()], rotation: [0, theta, 0], scale: 0.5 };
}).bind(mesh, { phase: new Float64Array(mesh.count) });
orbit.time = 2;
orbit.unbind(mesh);
// @ts-expect-error A pose always has three components per position.
new TransformBatch(({ time }) => ({ position: [time, 0] }));
