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

const out = process.argv[2] || 'target/beacon-replay';
const summary = await replay({
  entry: 'examples/beacon-isles/main.ts',
  input: 'examples/beacon-isles/guard-replay.json',
  ticks: 540,
  stillTick: 230,
  levelTicks: stages.map(([tick]) => tick),
  verify,
  out,
});
console.log(JSON.stringify({ out, ...summary }));
