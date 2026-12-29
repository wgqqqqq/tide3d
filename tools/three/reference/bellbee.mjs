import assert from 'node:assert/strict';
import { checkGame } from './game-check.mjs';

// Walk the board with real key and panel events. Each X rings or accepts the
// result. Wait for the bee to land before recording a checkpoint.
const driver = `
const read = () => ({
  ...game.levels.gameplay().components.run,
  panels:game.renderer.info.tide.overlayMeshes,
  probe:game.renderer.info.tide.environmentMap,
});
const touch = globalThis.__tideHost.touch;
let route='',due=0;
function play(path) {
  route=path;
  due=game.tick+1;
}
game.onTick(()=>{
  if (!route || game.tick<due) return;
  const key=route.charAt(0);
  route=route.slice(1);
  due=game.tick+10;
  if(key==='!'||key==='>') {
    const ring = key === '!';
    const box = ring ? read().controls.commands : read().controls.pad;
    const u = box.x + box.width * (ring ? 0.5 : 176 / 208);
    const v = box.y + box.height * (ring ? 40 / 204 : 124 / 228);
    touch(6,'start',u,v);
    touch(6,'end',u,v);
  } else tap(key==='X'?'Space':'Key'+key);
});
const step=(name,stage,phase,n,path)=>[
 name,s=>s.controls.commands&&!route&&game.tick>=due+7&&s.stage===stage&&s.phase===phase&&s.ringsUsed===n,
 ()=>play(path)
];
const stops=[
 step('cove',1,'playing',0,'!'),
 step('ring',1,'playing',1,'X'),
 step('lost',1,'lost',2,'Z'),
 step('undo',1,'playing',1,'R'),
 step('retry',1,'playing',0,'>X'),
 step('empty',1,'playing',0,'AXDWWDDSSD'),
 step('shore',1,'playing',1,'X'),
 step('clear',1,'cleared',2,'X'),
 step('tangle',2,'playing',0,'X'),
 step('flip',2,'playing',1,'SDXSDDWDWDWX'),
 step('second',2,'cleared',3,'!'),
 step('crown',3,'playing',0,'XSDXAWWDDDDSX'),
 step('last',3,'playing',3,'SAX'),
 step('won',3,'won',4,'X'),
 step('restart',1,'playing',0,'')
];
`;
const tags =
  'cove ring lost undo retry empty shore clear tangle flip second crown last won restart'.split(
    ' ',
  );
export const result = await checkGame('bellbee', driver, tags, (rows) => {
  for (const s of rows) {
    assert.equal(s.panels, 6);
    assert.equal(s.probe, 'equirectangular');
    assert.equal(s.ringsLeft + s.ringsUsed, s.stage + 1);
    assert.equal(s.opened, s.flowers.filter((f) => f.open).length);
    const targets = s.flowers
      .filter((f) => Math.abs(f.x - s.bee.x) + Math.abs(f.z - s.bee.z) === 1)
      .map((f) => ({ x: f.x, z: f.z, willOpen: !f.open }));
    assert.deepEqual(s.targets, targets);
    assert.equal(s.opened === s.total, ['won', 'cleared'].includes(s.phase));
  }
  const [
    start,
    ring,
    lost,
    undo,
    retry,
    empty,
    shore,
    clear,
    tangle,
    flip,
    second,
    crown,
    last,
    won,
    reset,
  ] = rows;
  assert.equal(start.targets.length, 3);
  assert.equal(ring.opened, 3);
  assert.equal(lost.opened, 0);
  assert.deepEqual(undo.flowers, ring.flowers);
  assert.equal(retry.retries, 1);
  assert.equal(empty.bee.x, 2);
  assert.equal(empty.targets.length, 0);
  assert.equal(shore.bee.x, 5);
  assert.equal(clear.opened, 6);
  assert.equal(tangle.opened, 2);
  assert.equal(flip.opened, 3);
  assert.equal(second.opened, 6);
  assert.equal(crown.opened, 3);
  assert.equal(last.ringsLeft, 1);
  assert.equal(won.opened, 7);
  assert.equal(reset.retries, 0);
  assert.deepEqual(reset.flowers, start.flowers);
  assert.deepEqual(reset.bee, start.bee);
});

// Host size and capture tick may differ. Compare the complete puzzle state.
const { web, macos } = result.report;
if (web && macos) {
  const fields =
    'capture stage name phase bee opened total ringsLeft ringsUsed flowers targets retries'.split(
      ' ',
    );
  const puzzle = (row) => fields.map((field) => row[field]);
  assert.deepEqual(web.map(puzzle), macos.map(puzzle));
}
