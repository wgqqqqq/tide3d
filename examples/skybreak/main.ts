/// <reference path="./assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, type GameModel } from '@tide3d/engine';
import { daylight, course } from './world';
import { hud } from './hud';
import suit from './aviator.glb';
import shot from '../ramp-yard/clack.wav';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(52, 1.6, 0.08, 155);
const game = new Game({
  scene,
  camera,
  touch: true,
  panelInput: true,
  look: true,
  saveKey: 'skybreak.1',
  keys: { KeyW: 'up', KeyA: 'left', KeyS: 'down', KeyD: 'right', KeyF: 'attack' },
});
daylight(scene);
let best = game.load<{ best: number }>()?.best ?? 0;
const pilot = game.models.load(suit);
game.levels.add('ridge', (level) => {
  const hero = new T.Group();
  hero.position.set(0, 0.9, 6);
  hero.rotation.y = Math.PI;
  level.add(hero);
  const body = level.character(hero, { height: 1.8, radius: 0.34, speed: 5.6, jumpHeight: 1.36 });
  let model: GameModel | undefined;
  level.whenReady(pilot, (m) => {
    model = m;
    m.scene.scale.setScalar(1.13);
    m.scene.position.y = -0.9;
    m.scene.traverse((o) => {
      o.castShadow = true;
    });
    hero.add(m.scene);
    m.play('Idle');
  });
  const { deck, exit, gate, beam, drones } = course(level);
  gate.visible = beam.visible = false;
  const ui = hud(level);
  level.sound('shot', shot, { volume: 0.65 });
  let hp = 5,
    kills = 0,
    cooldown = 0,
    fire = false,
    ferry = 0,
    outcome = '',
    clock = 0;
  let yaw = 0,
    elevation = 2.25;
  function follow() {
    const { x, y, z } = hero.position;
    camera.position.set(x + Math.sin(yaw) * 5.15, y + elevation, z + Math.cos(yaw) * 5.15);
    camera.lookAt(x - Math.sin(yaw) * 3.1, y + 0.32, z - Math.cos(yaw) * 3.1);
  }
  follow();
  level.onInput('restart', () => game.levels.go('ridge'));
  level.onInput('interact', () => {
    yaw = 0;
    elevation = 2.25;
  });
  level.onInput('attack', () => {
    fire = true;
  });
  level.onInput('jump', () => {
    if (model && !outcome && body.jump()) game.audio.play('jump');
  });
  level.inspect('run', () => ({
    ready: !!model,
    x: hero.position.x,
    y: hero.position.y,
    z: hero.position.z,
    hp,
    kills,
    ferry,
    grounded: body.grounded,
    riding: body.support === deck,
    clip: model?.current ?? '',
    yaw,
    outcome,
    best,
  }));
  level.onTick(({ tick, delta }) => {
    if (!model || outcome) return;
    clock += delta;
    const { x, y, z } = hero.position;
    const [dx, dy] = game.input.look();
    yaw -= dx * 5;
    elevation = T.MathUtils.clamp(elevation + dy * 6, 0.35, 5);
    const [sx, sz] = game.input.axis(),
      c = Math.cos(yaw),
      s = Math.sin(yaw);
    const vx = sx * c + sz * s,
      vz = sz * c - sx * s;
    if ((vx || vz) && cooldown <= 7) hero.rotation.y = Math.atan2(vx, vz);
    // The moving support carries the capsule. No hand-written platform offsets.
    if ((body.support === deck && kills >= 2 && z < -12.8) || ferry > 0) {
      ferry = Math.min(1, ferry + delta * 0.5);
      deck.moveTo(0, 1.32, -13.2 - 8 * (0.5 - 0.5 * Math.cos(Math.PI * ferry)));
    }
    // Keep steering active on the deck, but brake at the forward edge until docking.
    const brake = body.support === deck && ferry < 1 && z <= deck.worldPosition[2] - 0.95;
    body.walk([vx, brake ? Math.max(vz, 0) : vz]);
    cooldown = Math.max(0, cooldown - 1);
    beam.visible = cooldown > 9;
    let closest = 8.1,
      enemy: (typeof drones)[number] | undefined;
    for (const target of drones) {
      if (!target.hp) continue;
      const { bot, eye } = target;
      bot.position.y = target.y + Math.sin(tick * 0.055 + target.y) * 0.18;
      const d = bot.position.distanceTo(hero.position);
      bot.rotation.y = Math.atan2(x - bot.position.x, z - bot.position.z);
      if (d < closest) {
        closest = d;
        enemy = target;
      }
      if (d < 4.1) {
        if (++target.windup > 145) {
          hp = Math.max(0, hp - 1);
          target.windup = 0;
          game.audio.play('hit');
        }
      } else target.windup = 0;
      eye.scale.setScalar(0.2 + (0.24 * target.windup) / 145);
    }
    if ((fire || game.input.held('attack')) && !cooldown) {
      cooldown = 15;
      const from = new T.Vector3(x + 0.31 * c, y + 0.32, z - 0.31 * s);
      const to = enemy?.bot.position ?? new T.Vector3(x - s * 8, y + 0.32, z - c * 8);
      hero.rotation.y = Math.atan2(to.x - x, to.z - z);
      beam.visible = true;
      beam.position.lerpVectors(from, to, 0.5);
      beam.scale.z = from.distanceTo(to);
      beam.lookAt(to);
      game.audio.playAt('shot', hero, { distance: 8 });
      if (enemy && --enemy.hp === 0) {
        enemy.bot.visible = false;
        kills++;
        game.audio.play('pickup');
      }
    }
    fire = false;
    model.play(!body.grounded ? 'Jump' : sx || sz ? 'Run' : cooldown > 7 ? 'Strike' : 'Idle', {
      fade: 0.07,
    });
    exit.rotation.z = clock * 0.37;
    gate.visible = kills === 3;
    if (y < -2 || !hp) {
      outcome = y < -2 ? 'FELL' : 'KNOCKED OUT';
      game.audio.play('hit');
    } else if (gate.visible && Math.abs(x) < 2 && Math.abs(z + 34) < 1.5) {
      outcome = 'CLEARED';
      game.audio.play('win');
      best = best ? Math.min(best, clock) : clock;
      game.save({ best });
    }
    if (outcome) body.walk([0, 0]);
    const goal =
      ferry === 1 && z > -27 && z < -23
        ? 'JUMP THE BARRIER'
        : enemy
          ? 'LOCKED   /   HOLD F'
          : z > -5
            ? 'CLIMB THE BRIDGE'
            : ferry === 0
              ? kills < 2
                ? 'CLEAR BOTH DRONES'
                : 'BOARD THE CYAN LIFT'
              : ferry < 1
                ? 'HOLD POSITION'
                : z > -27
                  ? 'JUMP THE BARRIER'
                  : kills < 3
                    ? 'CLEAR ALL DRONES'
                    : 'ENTER THE GATE';
    ui(hp, kills, goal, outcome, clock, best);
    follow();
  });
});
game.levels.go('ridge');
game.start();
