// Fixed-input checks only. Interactive keyboard, storage and restart tests live in beacon.mjs.
import assert from 'node:assert/strict';
import { replay } from '../../agent/replay.mjs';

// Before/after each assist, the player's input must damage the crab even
// between regular NPC attacks. The final blow is capped by its remaining HP.
const stages = [
  [30, 'dialogue', 'available', 6, 16],
  [55, 'dialogue', 'available', 6, 16],
  [80, 'chasing', 'active', 6, 16],
  [172, 'fighting', 'active', 5, 14],
  [220, 'fighting', 'active', 5, 12],
  [229, 'fighting', 'active', 5, 12],
  [230, 'fighting', 'active', 5, 9],
  [232, 'fighting', 'active', 4, 9],
  [268, 'fighting', 'active', 4, 7],
  [274, 'fighting', 'active', 4, 7],
  [275, 'fighting', 'active', 4, 4],
  [292, 'fighting', 'active', 3, 4],
  [316, 'fighting', 'active', 3, 2],
  [319, 'fighting', 'active', 3, 2],
  [320, 'returning', 'ready', 3, 0],
  [398, 'idle', 'ready', 3, 0],
  [499, 'idle', 'ready', 3, 0],
  [500, 'patrol', 'completed', 3, 0],
  [540, 'patrol', 'completed', 3, 0],
];

function verify(final, checkpoints) {
  const history = checkpoints.map(({ tick, state }, i) => {
    const npc = state.components['npc:lan'];
    const { quest, hp, enemyHp, reward } = npc.behavior;
    const { coins, quests } = state.campaigns.keeper;
    assert.deepEqual([tick, npc.state, quest, hp, enemyHp], stages[i]);
    assert.deepEqual(
      [reward, coins, quests.badge],
      tick < 500 ? [null, 0, 0] : ['巡港星章', 12, 1],
    );
    return { tick, state: npc.state, quest, hp, enemyHp, reward, coins };
  });
  const object = (id) => final.scene.find((item) => item.gameIds?.includes(id));
  assert.equal(object('reef.crab').visible, false);
  assert.deepEqual(object('player').worldPosition, [0, 0, 0]);
  assert.equal(final.campaigns.keeper.coins, 12);
  assert.equal(final.components['npc:lan'].behavior.reward, '巡港星章');
  return {
    history,
    player: object('player').worldPosition,
    crabVisible: object('reef.crab').visible,
  };
}

// Select one immutable input per invocation so a long regression can be
// rerun without replacing the original patrol evidence.
const routes = {
  guard: ['guard-replay', 540, 230, stages.map(([tick]) => tick)],
  main: ['replay', 1320, 283, [103, 283, 683, 810, 903, 1140, 1320]],
  rpg: ['rpg-replay', 2750, 810, [230, 500, 730, 810, 1530, 1810, 2320, 2580, 2750]],
  rescue: ['rescue-replay', 2750, 810, [230, 500, 730, 810, 1530, 1810, 2070, 2580, 2750]],
};
const route = process.argv[3] ?? 'guard';
assert(Object.hasOwn(routes, route), 'Expected guard, main, rpg or rescue');
const [file, ticks, stillTick, levelTicks] = routes[route];

function verifyTravel(final, checkpoints) {
  const player = final.scene.find((item) => item.gameIds?.includes('player')).worldPosition;
  assert(Math.abs(player[0]) < 1e-6 && player[1] === 0 && Math.abs(player[2] + 14.24) < 1e-4);
  const { gate, beacon, wind, shells } = final.progress;
  assert.deepEqual([gate, beacon, wind, shells], [1, 1, 2, route === 'main' ? 3 : 0]);
  const result = { route, gate, beacon, wind, shells, player: player.map((v) => +v.toFixed(4) || 0) };
  if (route === 'main') return result;
  const { parties, campaigns } = checkpoints.find((p) => p.tick === 810).state;
  const [tank, healer] = parties.west.allies;
  assert.deepEqual([tank.target, healer.target, tank.threat, healer.healing], ['violet', 'violet', 24, 2]);
  assert.equal(campaigns.keeper.cooldowns.wave, 75);
  const { level, xp, coins, gear, quests } = final.campaigns.keeper;
  const hunt = route === 'rpg';
  assert.deepEqual([level, xp, coins], [3, 300, hunt ? 25 : 22]);
  assert(gear.includes(hunt ? 'plume' : 'bell'));
  assert.deepEqual(Object.values(quests), [1, 1, 1, 1, 1, 1]);
  const allies = final.parties.west.allies;
  assert.deepEqual([allies[0].hp, allies[1].hp, allies[1].healing], [19, 17, 12]);
  return { ...result, level, xp, coins, gear, quests };
}

const out = process.argv[2] || 'target/beacon-replay';
const summary = await replay({
  entry: 'examples/beacon-isles/main.ts',
  input: 'examples/beacon-isles/' + file + '.json',
  ticks,
  stillTick,
  levelTicks,
  verify: route === 'guard' ? verify : verifyTravel,
  out,
});
console.log(JSON.stringify({ out, ...summary }));
