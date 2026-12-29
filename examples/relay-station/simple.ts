import { relay } from './stage';

const station = relay();
const { game, player, deck, wall, stop } = station;
const { input, physics } = game;
station.sun.castShadow = true;

const initial = { x: -2, y: 0.9, z: 0.42, lit: false, cells: 1, uses: 0 };
let state = game.loadOr(initial);
player.position.set(state.x, state.y, state.z);
physics.attach(deck, { type: 'static', size: [14, 1, 4.4] });
for (const obstacle of [wall, stop]) {
  physics.attach(obstacle, { type: 'static', size: [1, 2, 1.2] });
}
const body = physics.character(player, { speed: 6, height: 1.8, radius: 0.34 });

game.onTick(() => {
  const reset = input.pressed('reset');
  if (reset) body.teleport(initial.x, initial.y, initial.z);
  body.walk([reset ? 0 : input.axis()[0], 0]);
});

game.afterPhysics(() => {
  const reset = input.pressed('reset');
  if (reset) state = game.restart(initial);
  [state.x, state.y, state.z] = body.worldPosition;
  if (!reset && input.pressed('use') && state.x >= 0.63 && !state.lit && state.cells > 0) {
    state.cells -= 1;
    state.lit = true;
    state.uses += 1;
  }
  if (!reset && input.pressed('save')) game.save(state);
  station.show(state);
});

station.show(state);
game.start();
