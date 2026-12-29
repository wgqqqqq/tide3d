import { relay, type Reading } from './stage';

const station = relay();
const { game, player, deck, wall, stop } = station;
const { input, physics } = game;
station.sun.castShadow = true;

type Checkpoint = Reading & { y: number; z: number };
const initial: Checkpoint = { x: -2, y: 0.9, z: 0.42, lit: false, cells: 1, uses: 0 };
const saved = game.load<Checkpoint>() ?? initial;
let { lit, cells, uses } = saved;

player.position.set(saved.x, saved.y, saved.z);
physics.attach(deck, { type: 'static', size: [14, 1, 4.4] });
for (const obstacle of [wall, stop]) {
  physics.attach(obstacle, { type: 'static', size: [1, 2, 1.2] });
}
const body = physics.character(player, { speed: 6, height: 1.8, radius: 0.34 });

// Only the fixed step receiving an edge may act on it, even during catch-up.
let useTick = -1;
let saveTick = -1;
let resetTick = -1;
input.on('use', ({ tick }) => { useTick = tick; });
input.on('save', ({ tick }) => { saveTick = tick; });
input.on('reset', ({ tick }) => { resetTick = tick; });

game.onTick(({ tick }) => {
  if (tick === resetTick) {
    body.teleport(initial.x, initial.y, initial.z);
    body.walk([0, 0]);
    return;
  }
  const direction = Number(input.held('right')) - Number(input.held('left'));
  body.walk([direction, 0]);
});

game.afterPhysics(({ tick }) => {
  const [x, y, z] = body.worldPosition;
  if (tick === resetTick) {
    ({ lit, cells, uses } = initial);
    // Replace prior progress in the existing slot with a fresh start.
    game.save(initial);
  } else {
    if (tick === useTick && x >= 0.63 && !lit && cells > 0) {
      cells -= 1;
      lit = true;
      uses += 1;
    }
    if (tick === saveTick) game.save({ x, y, z, lit, cells, uses });
  }
  station.show({ x, lit, cells, uses });
});

station.show({ x: player.position.x, lit, cells, uses });
game.start();
