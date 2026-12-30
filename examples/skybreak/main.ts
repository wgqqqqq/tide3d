/// <reference path="./assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, physics, models, audio, ui, GamePanel, type GameModel, type SceneAsset, type Level } from '@tide3d/engine';
import { addCombat, addThirdPerson } from '@tide3d/engine/kits';
import { daylight, course } from './world';
import { hud } from './hud';
import { effects } from './effects';
import suit from './aviator.glb';
import kit from './kit.glb';
import layout from './ridge.json';
import shot from '../ramp-yard/clack.wav';

const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(52, 1.6, 0.08, 165);
const game = new Game({
  systems: [levels, physics, models, audio, ui],
  scene,
  camera,
  touch: true,
  panelInput: true,
  look: true,
  saveKey: 'skybreak.2.v2',
  keys: {
    KeyW: 'up',
    KeyA: 'left',
    KeyS: 'down',
    KeyD: 'right',
    KeyF: 'attack',
    KeyQ: 'dodge',
    KeyL: 'lock',
  },
});
daylight(scene);
let best = game.load<{ best: number }>()?.best ?? 0;
game.audio.define('boost', { frequency: 180, endFrequency: 930, duration: 0.18, volume: 0.07 });
game.audio.define('alarm', { frequency: 645, endFrequency: 185, duration: 0.23, volume: 0.054 });

function mission(level: Level<'physics' | 'ui' | 'audio'>, asset: SceneAsset, pilot: GameModel) {
  const stage = asset.spawn(level);
  const hero = stage.get('pilot');
  hero.rotation.y = Math.PI;
  hero.add(pilot.scene);
  level.onLeave(() => hero.remove(pilot.scene));
  const body = level.character(hero, { speed: 5.6, jumpHeight: 1.36 });
  const rig = addThirdPerson(level, body, { sprintMultiplier: 2.15, height: 2.15, distance: 5.1 });
  const { deck, exit, gate, beam, drones, seals, shield } = course(level, stage);
  const boss = drones.find((d) => d.boss)!;
  const fx = effects(level, hero),
    ui = hud(level);
  level.sound('shot', shot, { volume: 0.58 });
  const anim = level.own(
    pilot.animator(
      {
        idle: 'Idle',
        run: 'Run',
        jump: 'Jump',
        fire: { clip: 'Strike', once: true, priority: 1, speed: 2, markers: { report: 0.16 } },
        hurt: { clip: 'Hurt', once: true, priority: 2 },
        dash: { clip: 'Dash', once: true, priority: 3, speed: 1.01 },
      },
      {
        fade: 0.055,
        onMarker: ({ marker }) => {
          if (marker === 'report') game.audio.playAt('shot', hero, { distance: 8 });
        },
      },
    ),
  );
  const combat = addCombat(level, {
    hp: 5,
    shield: 1,
    damage: 1,
    range: 9.4,
    cooldownTicks: 13,
    dodgeTicks: 18,
    dodgeCooldownTicks: 54,
    enemies: drones.map((d) =>
      d.boss
        ? { hp: 12, shield: 4, damage: 2, range: 10, windupTicks: 62, cooldownTicks: 37 }
        : { hp: 3, damage: 1, range: 4.35, windupTicks: 68, cooldownTicks: 58 },
    ),
  });
  const archon = combat.enemies[boss.index];
  let outcome = '',
    clock = 0,
    ferry = 0,
    loot = 0,
    evades = 0,
    dashes = 0,
    hits = 0,
    warning = 0;
  let shoot = false,
    dodge = false,
    flash = 0,
    toast = '',
    toastTicks = 0;
  const announce = (message: string) => {
    toast = message;
    toastTicks = 39;
  };
  const home = deck.worldPosition[2];
  const target = (i: number) => drones[i]?.bot;
  const goal = (z: number) => {
    if (outcome) return outcome === 'CLEARED' ? 'MISSION COMPLETE' : 'MISSION FAILED';
    if (
      !combat.dodgeCooldownTicks &&
      combat.enemies.some((e) => e.windupTicks > 0 && e.windupTicks <= 18)
    )
      return 'DODGE NOW';
    if (toastTicks > 0) return toast;
    if (z > -5) return !combat.kills ? 'HOLD FIRE TO ATTACK' : 'CROSS THE BRIDGE';
    if (ferry === 0) return combat.kills < 3 ? 'CLEAR THE DOCK' : 'BOARD THE SHUTTLE';
    if (ferry < 1) return 'CROSSING THE RIFT';
    if (z > -27) return 'JUMP THE BARRIER';
    if (archon.hp > 0) return 'BREAK THE ARCHON';
    return gate.visible ? 'ENTER THE GATE' : 'CLEAR THE ARENA';
  };
  level.onInput('restart', () => game.levels.go('ridge'));
  level.onInput('interact', () => rig.recenter());
  level.onInput('attack', () => {
    shoot = true;
  });
  level.onInput('dodge', () => {
    dodge = true;
  });
  level.onInput('jump', () => {
    if (!outcome && body.jump()) game.audio.play('jump');
  });
  level.inspect('run', () => ({
    ready: true,
    x: hero.position.x,
    y: hero.position.y,
    z: hero.position.z,
    hp: combat.hp,
    locked: game.input.held('lock') && combat.target >= 0,
    shield: combat.shield,
    kills: combat.kills,
    ferry,
    grounded: body.grounded,
    riding: body.support === deck,
    clip: pilot.current ?? '',
    action: anim.state,
    base: anim.base,
    yaw: rig.yaw,
    occluded: rig.occluded,
    boss: archon.hp,
    bossShield: archon.shield,
    charge: warning,
    hits,
    evades,
    dashes,
    loot,
    outcome,
    best,
    active: asset.active,
    assets: asset.assetCount,
  }));
  level.onTick(({ delta }) => {
    if (outcome) return;
    clock += delta;
    const { position } = hero,
      { z, y } = position;
    if ((body.support === deck && combat.kills >= 3 && z < home + 0.4) || ferry > 0) {
      ferry = Math.min(1, ferry + delta * 0.5);
      deck.moveTo(0, 1.32, home - 8 * (0.5 - 0.5 * Math.cos(Math.PI * ferry)));
    }
    // Widen the view smoothly while approaching the boss arena.
    const fov = 52 + 16 * T.MathUtils.smoothstep(-z, 22, 31);
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    const distances = drones.map(({ bot, boss, home, index }) => {
      bot.position.x = home.x + Math.sin(clock * 1.3 + index) * (boss ? 1.95 : 0.56);
      bot.position.y = home.y + Math.sin(clock * 2.6 + index) * 0.23;
      bot.rotation.y = Math.atan2(position.x - bot.position.x, z - bot.position.z);
      // The energy barrier blocks the boss until the pilot clears the jump.
      return boss && z > -27.45 ? Infinity : bot.position.distanceTo(position);
    });
    const attack =
      (shoot || game.input.held('attack')) &&
      !combat.dodgeTicks &&
      !(dodge && !combat.dodgeCooldownTicks);
    const event = combat.step(distances, { attack, dodge });
    shoot = dodge = false;
    const aiming = target(combat.target);
    const brake = body.support === deck && ferry < 1 && z <= deck.worldPosition[2] - 0.95;
    const dashing = event.dodged || combat.dodgeTicks > 0;
    rig.update({
      sprint: dashing,
      face: attack ? (target(event.hit) ?? aiming) : undefined,
      lockOn: game.input.held('lock') ? aiming : undefined,
      filter: brake ? (x, z) => [x, Math.max(z, 0)] : undefined,
    });
    anim.set(!body.grounded ? 'jump' : rig.moving ? 'run' : 'idle');
    if (event.dodged) {
      anim.trigger('dash');
      game.audio.play('boost');
      dashes++;
    }
    if (event.evaded) {
      evades++;
      announce('PERFECT DODGE');
      fx.burst(position, 18, true);
    }
    if (event.hurt) {
      hits++;
      anim.trigger('hurt');
      game.audio.play('hit');
      announce('HIT   /   Q TO DODGE');
    }
    if (event.fired) {
      if (!body.grounded || rig.moving || !anim.trigger('fire'))
        game.audio.playAt('shot', hero, { distance: 8 });
      const from = fx.muzzle(),
        to =
          target(event.hit)?.position ??
          from.clone().add(new T.Vector3(0, 0, 8).applyQuaternion(hero.quaternion));
      beam.position.lerpVectors(from, to, 0.5);
      beam.scale.z = from.distanceTo(to);
      beam.lookAt(to);
      flash = 5;
      if (event.hit >= 0) {
        drones[event.hit].blink = 5;
        fx.burst(to, event.killed < 0 ? 4 : 24);
        if (event.killed >= 0) game.audio.play('pickup');
      }
    }
    beam.visible = flash > 0;
    if (flash) flash--;
    warning = 0;
    for (const d of drones) {
      const e = combat.enemies[d.index];
      d.bot.visible = e.hp > 0;
      d.halo.visible = e.charge > 0;
      d.halo.scale.setScalar(1.4 - e.charge * 0.8);
      d.lock.visible = d.index === combat.target && !d.halo.visible;
      d.flash.visible = d.blink > 0;
      if (d.blink) d.blink--;
      warning = Math.max(warning, e.charge);
      if (e.windupTicks === 21) game.audio.play('alarm');
      if (e.attacked) fx.strike(d.bot.position);
    }
    fx.tick(dashing, beam.visible, warning, body.grounded);
    for (const seal of seals) {
      if (!seal.node.visible) continue;
      seal.node.rotation.y = clock * 2;
      seal.node.position.y = seal.y + Math.sin(clock * 3) * 0.11;
      if (position.distanceTo(seal.node.position) < 1.12) {
        seal.node.visible = false;
        loot++;
        game.audio.play('pickup');
        fx.burst(seal.node.position, 14, true);
      }
    }
    exit.rotation.z = clock * 0.37;
    if (!gate.visible && combat.kills === drones.length) {
      gate.visible = true;
      shield.visible = false;
      stage.body('shield').destroy();
      game.audio.play('win');
      announce('GATE OPEN');
    }
    if (y < -2 || event.died) {
      outcome = y < -2 ? 'FELL' : 'KNOCKED OUT';
      if (!event.hurt) game.audio.play('hit');
    } else if (gate.visible && position.distanceTo(exit.position) < 2.03) {
      outcome = 'CLEARED';
      game.audio.play('win');
      best = best ? Math.min(best, clock) : clock;
      game.save({ best });
    }
    if (outcome) {
      rig.enabled = false;
      beam.visible = false;
      fx.finish();
      anim.set('idle');
    }
    ui(combat, archon, z, loot, goal(z), outcome, clock, best, evades);
    if (toastTicks) toastTicks--;
  });
}

camera.position.set(0, 3.05, 11);
camera.lookAt(0, 1, 2);
const status = new GamePanel(400, 64);
let failure = '';
function loading(message: string) {
  status.clear();
  status.rect(0, 0, 400, 64, 0x0c203a);
  status.text(message, 200, 20, { align: 'center', scale: 3, color: 0x63f7e9 });
}
game.levels.add('loading', (level) => {
  loading('LOADING SKYBREAK');
  level.mount(status, { x: 0.34, y: 0.46, width: 0.32, height: 0.08 });
  level.inspect('run', () => ({ ready: false, failure }));
});
game.levels.go('loading');
game.start();
async function enter() {
  const [world, model] = await Promise.allSettled([
    game.loadScene(layout, { kit }),
    game.models.load(suit),
  ]);
  if (world.status === 'rejected') {
    if (model.status === 'fulfilled') model.value.dispose();
    throw world.reason;
  }
  if (model.status === 'rejected') {
    world.value.dispose();
    throw model.reason;
  }
  const asset = world.value,
    pilot = model.value;
  pilot.scene.scale.setScalar(1.13);
  pilot.scene.position.y = -0.9;
  game.levels.add('ridge', (l) => mission(l, asset, pilot));
  game.levels.go('ridge');
}
enter().catch((error) => {
  failure = String(error);
  loading('SCENE LOAD FAILED');
  console.error(failure);
});
