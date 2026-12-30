import * as T from '@tide3d/three';
import { Game, levels, physics, audio, ui } from '@tide3d/engine';
import { directions, Garden, type Direction } from './garden';
import { makePond } from './pond';
import { makeHud } from './hud';

const scene = new T.Scene();
scene.background = new T.Color(0x0b1830);
const camera = new T.PerspectiveCamera(26, 16 / 9, 0.1, 60);
camera.position.set(0, 13.6, 8.3);
camera.lookAt(0, 0, 0);
const game = new Game({
  systems: [levels, physics, audio, ui],
  scene, camera, gravity: 0, panelInput: true,
  keys: {
    KeyW: 'up', KeyS: 'down', KeyA: 'left', KeyD: 'right', KeyZ: 'undo',
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    KeyR: 'restart', Space: 'jump', Enter: 'jump',
  },
});

game.audio.define('wing', { frequency: 225, endFrequency: 348, duration: 0.074, volume: 0.043 });
game.audio.define('chime', { frequency: 905, endFrequency: 787, duration: 0.31, volume: 0.08 });
game.audio.define('rewind', { frequency: 620, endFrequency: 320, duration: 0.17, volume: 0.064 });
game.audio.define('bump', { frequency: 138, endFrequency: 74, duration: 0.11, volume: 0.056 });

game.levels.add('bellbee', level => {
  const pond = makePond(game, level);
  const hud = makeHud(game, level);
  let state = new Garden(1);
  let messageTicks = 0;
  let firstTick = true;
  let retries = 0;

  function refresh(message = '') {
    messageTicks = message ? 54 : 0;
    hud.paint(state, pond.nearby(state), message);
  }

  function begin(stage: number) {
    state = new Garden(stage);
    pond.reset(state);
    refresh();
  }

  function retry() {
    if (state.phase === 'won') {
      retries = 0;
      begin(1);
    } else {
      retries++;
      begin(state.stage);
    }
    game.audio.play('switch');
  }

  function play() {
    switch (state.phase) {
      case 'won':
      case 'lost':
        retry();
        return;
      case 'cleared':
        begin(state.stage + 1);
        game.audio.play('portal');
        return;
    }
    const targets = pond.nearby(state);
    if (!state.ring(targets)) {
      refresh('NO FLOWERS IN REACH');
      game.audio.play('bump');
      return;
    }
    pond.toll(state);
    const result: string = state.phase;
    game.audio.play(result === 'playing' ? 'chime' : result === 'lost' ? 'hit' : 'win');
    refresh();
  }

  for (const key of Object.keys(directions) as Direction[]) {
    level.onInput(key, () => {
      if (state.phase !== 'playing') return;
      if (!state.move(key)) {
        refresh('LAND ON A LEAF');
        game.audio.play('bump');
        return;
      }
      pond.move(state, key);
      game.audio.play('wing', { pan: (state.bee.x - 3) / 5 });
      refresh();
    });
  }
  level.onInput('restart', retry);
  level.onInput('jump', play);
  level.onInput('undo', () => {
    if (!state.undo()) return;
    pond.reset(state);
    game.audio.play('rewind');
    refresh();
  });
  level.onTick(({ delta }) => {
    pond.tick(state, delta);
    if (firstTick || (messageTicks > 0 && --messageTicks === 0)) {
      firstTick = false;
      refresh();
    }
  });

  level.inspect('run', () => ({
    stage: state.stage,
    name: state.spec.name,
    phase: state.phase,
    bee: { ...state.bee },
    opened: state.opened,
    total: state.flowers.length,
    ringsLeft: state.left,
    ringsUsed: state.history.length,
    flowers: state.flowers.map(f => ({ ...f })),
    targets: pond.nearby(state).map(f => ({ x: f.x, z: f.z, willOpen: !f.open })),
    retries,
    controls: hud.bounds(),
  }));

  pond.reset(state);
  // The physics world is first published by game.start. Paint the initial board
  // before then so the very first frame already teaches the three-flower ring.
  hud.paint(state, state.flowers.filter(f =>
    Math.abs(f.x - state.bee.x) + Math.abs(f.z - state.bee.z) === 1));
});
game.levels.go('bellbee');
game.start();
