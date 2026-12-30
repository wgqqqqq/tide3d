import * as T from '@tide3d/three';
import { addPickup, Game, levels as levelsSystem, physics, models, audio as audioSystem, ui as uiSystem, type Level } from '@tide3d/engine';
import diver from './diver.glb';
import { ruins } from './ruins';

async function play() {
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-9.5, 9.5, 5.94, -5.94, 0.1, 100);
  camera.position.set(2.6, 17, 19);
  camera.lookAt(0, 0.18, 0);
  const game = new Game({ systems: [levelsSystem, physics, models, audioSystem, uiSystem], scene, camera, touch: true, saveKey: 'tide-vault.v2' });
  const hero = new T.Group();
  hero.name = 'Diver';
  const model = await game.models.load(diver);
  model.scene.position.y = -0.65;
  hero.add(model.scene);
  scene.add(hero);
  const body = game.physics.attach(hero, { type: 'dynamic', size: [0.6, 1.3, 0.6] });
  const { levels, audio, ui, input } = game;
  const hint = (text: string) => ui.label('action', text, { anchor: 'bottom' });
  let atExit = false,
    won = false,
    opened = false,
    cores = 0;
  let respawn = [-5.65, 1.5];
  function score() {
    ui.label('keys', 'CORES ' + cores + '/2', {
      anchor: 'top-right',
      color: 0xffd565,
      progress: cores / 2,
    });
  }
  function enter(level: Level<'physics'>, night: boolean) {
    atExit = won = opened = false;
    cores = 0;
    const side = night ? -1 : 1;
    respawn = [-5.65, side * 1.5];
    body.teleport(respawn[0], 0.65, respawn[1]);
    hero.rotation.y = 0.45;
    model.play('Idle');
    ui.label('map', night ? '02 / EMBER' : '01 / ATOLL', { color: night ? 0xffaa86 : 0x77ffde });
    score();
    hint('FIND TWO GOLD CORES');
    const area = ruins(level, night);
    for (const gem of area.cores) addPickup(level, gem, { size: [1.05, 2, 1.05], onCollect: collect });
    const gate = level.body(area.gate, { type: 'static', size: [0.52, 3, 6.2] });
    level.body(area.pad, {
      type: 'sensor',
      size: [1.1, 1.5, 1.1],
      onEnter() {
        if (cores < 2 || opened) return;
        opened = true;
        respawn = [2.1, -side * 1.5];
        gate.destroy();
        area.unlock();
        audio.play('switch');
        hint(night ? 'JUMP OVER RED SPIKES' : 'REACH THE RING');
      },
    });
    for (const spike of area.traps)
      level.body(spike, {
        type: 'sensor',
        size: [0.5, 0.42, spike.userData.span],
        onEnter(actor) {
          audio.play('hit');
          actor.teleport(respawn[0], 0.65, respawn[1]);
          hint('OUCH! JUMP OVER RED SPIKES');
        },
      });
    level.body(area.portal, {
      type: 'sensor',
      size: [1.85, 2.8, 2],
      onEnter() {
        if (!opened) return;
        atExit = true;
        hint(night ? 'INTERACT TO RESTORE' : 'INTERACT TO TRAVEL');
      },
      onExit() {
        atExit = false;
        if (!won) hint('REACH THE RING');
      },
    });
  }
  levels.add('atoll', (level) => enter(level, false)).add('ember', (level) => enter(level, true));
  function collect() {
    audio.play('pickup');
    cores++;
    score();
    hint(cores === 2 ? 'STEP ON THE BLUE PAD' : 'ONE MORE CORE');
  }
  const jump = () => {
    if (!won && body.worldPosition[1] < 0.66) {
      body.applyImpulse(0, 6, 0);
      audio.play('jump');
    }
  };
  function restart() {
    levels.go('atoll');
    game.save({ stage: 'atoll', won: false });
  }
  input.on('restart', restart);
  input.on('jump', jump);
  input.on('interact', () => {
    if (won) return restart();
    if (!atExit) return jump();
    if (levels.current === 'atoll') {
      audio.play('portal');
      levels.go('ember');
    } else {
      won = true;
      hero.rotation.y = 0.15;
      model.play('Celebrate');
      audio.play('win');
      hint('VAULT RESTORED!  PLAY AGAIN');
    }
    game.save({ stage: 'ember', won });
  });
  game.onTick(() => {
    const held = (key: string) => Number(!won && input.held(key));
    const x = held('right') - held('left'),
      z = held('down') - held('up');
    const speed = 4.5 / Math.max(1, Math.hypot(x, z));
    body.move(x * speed, z * speed);
    if (x || z) hero.rotation.y = Math.atan2(x, z);
    if (!won) model.play(x || z ? 'Walk' : 'Idle');
  });
  const save = game.load<{ stage: string; won: boolean }>();
  levels.go(save?.stage === 'ember' && !save.won ? 'ember' : 'atoll');
  game.start();
}
play();
