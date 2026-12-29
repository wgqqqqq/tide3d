import { relay, type Reading } from './stage';

const station = relay();
const { game, player, deck, wall, stop } = station;
const { physics, input } = game;
station.sun.castShadow = true;

type Checkpoint = Reading & { y: number; z: number };
const initial: Checkpoint = {
  x: -2, y: 0.9, z: 0.42,
  lit: false, cells: 1, uses: 0,
};

// Restore the model before the physics engine takes ownership of its pose.
const start = game.load<Checkpoint | null>() ?? initial;
let { lit, cells, uses } = start;
player.position.set(start.x, start.y, start.z);
physics.attach(deck, { type: 'static', size: [14, 1, 4.4] });
for (const obstacle of [wall, stop]) {
  physics.attach(obstacle, { type: 'static', size: [1, 2, 1.2] });
}
const pilot = physics.character(player, { radius: 0.34, height: 1.8, speed: 6 });

// Action edges expire at the end of their own fixed step, even during catch-up.
let useTick = 0;
let saveTick = 0;
let resetTick = 0;
input.on('use', ({ tick }) => { useTick = tick; });
input.on('save', ({ tick }) => { saveTick = tick; });
input.on('reset', ({ tick }) => { resetTick = tick; });

game.onTick(({ tick }) => {
  if (tick === resetTick) {
    pilot.teleport(initial.x, initial.y, initial.z);
    pilot.walk([0, 0]);
    return;
  }
  const axis = Number(input.held('right')) - Number(input.held('left'));
  pilot.walk([axis, 0]);
});

game.afterPhysics(({ tick }) => {
  const [x, y, z] = pilot.worldPosition;
  if (tick === resetTick) {
    ({ lit, cells, uses } = initial);
    game.save(null);
  } else {
    if (tick === useTick && x >= 0.63 && !lit && cells > 0) {
      cells -= 1;
      lit = true;
      uses += 1;
    }
    if (tick === saveTick) game.save<Checkpoint>({ x, y, z, lit, cells, uses });
  }
  station.show({ x, lit, cells, uses });
});

game.start();
station.show({ x: pilot.worldPosition[0], lit, cells, uses });
