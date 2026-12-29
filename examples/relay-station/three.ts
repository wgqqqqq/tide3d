import { relay, type Reading } from './stage';

const station = relay();
const { game, player } = station;
const { input, physics } = game;
station.sun.castShadow = true;

type Checkpoint = Reading & { y: number; z: number };
const start: Checkpoint = { x: -2, y: 0.9, z: 0.42, lit: false, cells: 1, uses: 0 };
const saved = game.load<Checkpoint | null>() ?? start;
let { lit, cells, uses } = saved;

// Restore the center before physics takes ownership of the model.
player.position.set(saved.x, saved.y, saved.z);
physics.attach(station.deck, { type: 'static', size: [14, 1, 4.4] });
for (const obstacle of [station.wall, station.stop]) {
  physics.attach(obstacle, { type: 'static', size: [1, 2, 1.2] });
}
const hero = physics.character(player, { speed: 6, radius: 0.34, height: 1.8 });

// Carry each rising edge only through the fixed step that consumed it.
let useTick = 0;
let saveTick = 0;
let resetTick = 0;
input.on('use', ({ tick }) => { useTick = tick; });
input.on('save', ({ tick }) => { saveTick = tick; });
input.on('reset', ({ tick }) => { resetTick = tick; });

game.onTick(({ tick }) => {
  if (tick === resetTick) {
    hero.walk([0, 0]);
    hero.teleport(start.x, start.y, start.z);
    return;
  }
  const direction = Number(input.held('right')) - Number(input.held('left'));
  hero.walk([direction, 0]);
});

game.afterPhysics(({ tick }) => {
  const [x, y, z] = hero.worldPosition;
  if (tick === resetTick) {
    ({ lit, cells, uses } = start);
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

station.show({ x: player.position.x, lit, cells, uses });
game.start();
