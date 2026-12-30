import * as T from '@tide3d/three';
import { getNPC, Goals, Game, levels, physics, audio, ui, GameSession, GridNavigator } from '@tide3d/engine';
import { celebration, scenery, traveller, treasure, windSeal } from './art';
import { crossing, origin } from './world';
import { panels } from './hud';
import { portGuard } from './guard';
import { adventure } from './adventure';
import { harborCast } from './harbor';

const scene = new T.Scene();
const camera = new T.OrthographicCamera(-12, 12, 7.5, -7.5, 0.2, 130);
const goals = new Goals();
const game = new Game({
  systems: [levels, physics, audio, ui],
  progress: goals,
  scene,
  camera,
  gravity: 0,
  saveKey: 'beacon-isles.v2',
  panelInput: true,
  touch: true,
  keys: {
    KeyA: 'left',
    KeyD: 'right',
    KeyW: 'up',
    KeyS: 'down',
    KeyP: 'pause',
    KeyQ: 'map',
    KeyM: 'sound',
    KeyF: 'assist',
    KeyK: 'skills',
    KeyB: 'shop',
    KeyI: 'bag',
    KeyH: 'crystal',
    KeyJ: 'gateHit',
    KeyG: 'gateRepair',
    KeyT: 'gateClose',
    Digit1: 'one',
    Digit2: 'two',
    Digit3: 'three',
    KeyX: 'cancel',
    Enter: 'interact',
  },
});
const session = new GameSession();
const hud = panels(game, goals);
goals.add('wind', { target: 2 }).add('shells', { target: 3 }).add('gate').add('beacon');
const empty = goals.snapshot();
const seals = ['grove.wind', 'mill.wind'];
const shells = ['grove.shell', 'mill.shell', 'harbor.shell'];
let picked = new Set<string>();
let saved = true;
function save() {
  try {
    game.save({ items: [...picked] });
    saved = true;
  } catch {
    saved = false;
  }
}
function clearProgress() {
  picked.clear();
  game.load({ version: 2, progress: empty, data: null });
}
try {
  const state = game.load<{ items: string[] }>();
  if (state) {
    picked = new Set(state.items);
    const count = (ids: string[]) => ids.filter((id) => picked.has(id)).length;
    if (
      count(seals) !== goals.get('wind') ||
      count(shells) !== goals.get('shells') ||
      picked.size !== count(seals) + count(shells) ||
      (goals.complete('gate') && !goals.complete('wind')) ||
      (goals.complete('beacon') && !goals.complete('gate'))
    )
      clearProgress();
  }
} catch {
  clearProgress();
  saved = false;
}

let map = true;
let story: ReturnType<typeof adventure>;
function restart() {
  clearProgress();
  map = false;
  game.levels.go('isles');
  save();
  if (!session.restart()) session.start();
}
game.input.on('restart', restart);
game.input.on('sound', () => (game.audio.muted = !game.audio.muted));
game.input.on('pause', () => {
  if (!session.resume()) session.pause();
});
game.input.on('map', () => {
  if (!story.open && !getNPC(game.find('lan'))?.line) map = !map;
});

game.levels.add('isles', (level) => {
  const view = scenery(game, level);
  const showStars = celebration(level.root);
  const gate = crossing(level, goals.complete('gate'));
  const hero = traveller(),
    messenger = traveller(true);
  hero.node.name = 'keeper';
  level.add(level.register('player', hero.node));
  const body = level.body(hero.node, { type: 'dynamic', size: [0.52, 1, 0.52] });
  messenger.node.name = 'courier';
  messenger.node.position.set(1, 0, -4);
  level.actor(level.register('courier', messenger.node, ['friend']));
  const route = new GridNavigator(messenger.node, gate.grid, { origin, speed: 3.5 }).moveTo(1, -14);
  const gatePos = level.find('north.gate')!.position;
  const charms = seals.map((id, i) => {
    const { node, jewel } = windSeal(level.root, i ? 15 : -15, i ? 0x1acbd1 : 0xf25375);
    level.register(id, node, ['wind']);
    jewel.visible = !picked.has(id);
    return jewel;
  });
  const spots = [
    [-18, 2],
    [18, 2],
    [0, 5],
  ];
  shells.forEach((id, i) => {
    const obj = treasure(level.root, spots[i][0], spots[i][1]);
    level.register(id, obj, ['shells']);
    obj.visible = !picked.has(id);
  });
  // This level has a fixed set of pickups. Display names may change independently.
  const index = level.objectIndex();
  const pickups = (['wind', 'shells'] as const).flatMap((kind) =>
    level.query(kind).map((obj) => {
      const [id] = index.get(obj)!.gameIds;
      const icon = kind === 'wind' ? charms[seals.indexOf(id)] : obj;
      return { id, kind, icon, pos: obj.position, radius: kind === 'wind' ? 1.21 : 0.86 };
    }),
  );
  let t = 0,
    raising = false,
    notice = '',
    until = 0;
  const pos = hero.node.position;
  const near = (x: number, z: number, d: number) => Math.hypot(pos.x - x, pos.z - z) < d;
  const atGate = () => near(gatePos.x, gatePos.z, 2.6);
  const atLamp = () => near(0, -14.6, 2.35);
  const complete = () => goals.complete('beacon');
  const say = (text: string, duration = 1.42) => {
    notice = text;
    until = t + duration;
  };
  const cast = harborCast(level, hero.node);
  const lan = portGuard(
    level,
    gate.grid,
    cast.ranger,
    cast.crab,
    () => session.playing && !story?.open,
    (event) => {
      cast.event(event);
      if (event.type === 'attack') game.audio.play(event.assist ? 'jump' : 'hit');
      if (event.type === 'talk') game.audio.play('switch');
      if (event.type === 'reward') {
        game.audio.play('win');
        story.badge();
        say('获得巡港星章与 12 金币！');
      }
      save();
    },
  );
  story = adventure(game, level, gate.grid, hero.node, lan, view, () => session.playing, save, say);
  level.onInput('cancel', () => {
    if (session.playing && lan.line !== null) {
      lan.cancel();
      save();
    }
  });
  level.onInput('assist', () => {
    if (!session.playing || lan.behavior.quest !== 'active') return;
    if (lan.state !== 'fighting') say('等岚接近寄居蟹再助攻');
    else if (!lan.behavior.assist(hero.node)) say('靠近寄居蟹再按 F');
  });
  function gateLock() {
    if (!goals.complete('wind')) return '还需要两岛的风印';
    if (story.committed) return '先完成东岛的委托，再为信使开闸';
    return '';
  }
  function opened() {
    raising = false;
    if (!goals.complete('gate')) goals.advance('gate');
    save();
    say(gate.hp ? '风门开启，跟上信使' : '风门已击破，信使可以通行');
  }
  for (const id of ['gateHit', 'gateRepair', 'gateClose']) {
    level.onInput(id, () => {
      if (!session.playing || story.open || lan.line || complete()) return;
      if (!atGate()) return say('靠近北桥的风门再操作');
      if (id === 'gateHit') {
        if (!gate.hp) return say('风门已破，按 G 修复');
        const lock = gateLock();
        if (gate.hp === 1 && lock) return say(lock);
        gate.hit();
        game.audio.play('hit');
        if (!gate.hp) return opened();
        say(gate.hp === 1 ? '风门濒临破损' : '风门受损');
      } else if (id === 'gateRepair') {
        if (gate.hp === 3) return say('风门完好');
        gate.repair();
        game.audio.play('pickup');
        say(gate.open ? '风门已修复，按 T 关闸' : '风门已修复');
      } else {
        if (!gate.hp) return say('先按 G 修复风门');
        if (!gate.open) return say(raising ? '请等风门完全开启' : '风门已经关闭');
        if (!gate.close(hero.node, messenger.node)) return say('门下有人，离开通道再关闸');
        game.audio.play('switch');
        say('风门已关闭，按 E 再次开启');
      }
      save();
    });
  }
  function interact() {
    if (session.phase === 'paused') {
      session.resume();
      return;
    }
    if (session.phase === 'finished' || complete()) {
      restart();
      return;
    }
    if (session.start()) {
      map = false;
      game.audio.play('switch');
      return;
    }
    if (story.interact()) return;
    if (!map && lan.talk(hero.node)) return;
    if (atGate() && !gate.open) {
      const lock = gateLock();
      if (lock) say(lock);
      else if (!raising) {
        raising = true;
        game.audio.play('portal');
      }
    } else if (atLamp() && gate.open) {
      if (story.committed) {
        say('先完成东岛的委托，再点灯');
        return;
      }
      if (route.status === 'arrived') {
        goals.advance('beacon');
        story.light();
        game.audio.play('win');
        save();
        session.finish();
      } else say('等信使把灯芯送来');
    } else map = !map;
  }
  for (const id of ['interact', 'jump']) level.onInput(id, interact);

  const look = new T.Vector3();
  function present(delta = 0) {
    const { x, z } = pos;
    const region = z < -9 ? '北岬灯塔' : x < -8 ? '绯樱林' : x > 8 ? '向阳磨坊' : '风灯港';
    const menu = session.phase === 'menu';
    const wide = map;
    const close =
      near(0, 0, 4.3) &&
      (lan.line !== null ||
        lan.behavior.quest === 'active' ||
        lan.state === 'returning' ||
        lan.behavior.quest === 'failed');
    const zoom = wide ? 0.46 : close ? 1.68 : story.battle ? 1.46 : 1;
    if (camera.zoom !== zoom) {
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
    }
    look.set(
      wide ? 0 : close ? x * 0.4 + 0.55 : x,
      0,
      wide ? -6.7 : close ? z * 0.4 + 0.36 : z - 1.23,
    );
    camera.position.copy(look).add(new T.Vector3(0, 29, 25));
    camera.lookAt(look);
    view.animate(
      t,
      complete(),
      story.clock.hour,
      story.clock.weather === 'storm' ? 'storm' : 'clear',
    );
    cast.animate(lan, t, session.playing ? delta : 0);
    story.animate(t, delta);
    showStars(t, complete());
    charms.forEach((j, i) => {
      j.position.y = 1.72 + 0.19 * Math.sin(3 * t + i);
      j.rotation.y = 0.43 * Math.sin(3 * t);
    });
    messenger.unit.position.y = 0.09 + 0.08 * Math.sin(t * 6);
    const phase = session.phase;
    let task = '收集东西两岛的风印';
    let hint = '向左去绯樱林，向右去向阳磨坊';
    let actionId = 'interact';
    let cta = map ? '近景  Q' : '地图  Q';
    if (picked.has(seals[0])) hint = '沿木桥一直向右，前往向阳磨坊';
    if (picked.has(seals[1])) hint = '沿木桥一直向左，前往绯樱林';
    if (goals.complete('wind')) {
      task = '打开北桥的风门';
      hint = Math.abs(x) > 1.5 ? '返回风灯港的中央石道' : '沿石道向上走，靠近红色风门';
      if (atGate()) {
        hint = '风印就位，放行灯塔信使';
        cta = '开闸  E';
      }
    }
    if (gate.open) {
      task = '护送信使到北岬灯塔';
      hint = '向上过桥，陪信使把灯芯送到塔下';
      if (atLamp()) {
        task = route.status === 'arrived' ? '点亮灯塔' : '等待信使送达';
        cta = '点灯  E';
      }
    }
    if (session.playing && lan.behavior.quest === 'active' && near(0, 0, 6)) {
      actionId = 'assist';
      task =
        lan.state === 'blocked'
          ? '通路被阻挡'
          : lan.state === 'fighting'
            ? '夺回星章 · 协助岚'
            : '岚正在追赶寄居蟹';
      hint = '站在寄居蟹附近，按 F 发射海星';
      cta = '助攻  F';
    } else if (lan.state === 'returning' && near(0, 0, 6)) {
      task = '寄居蟹已逃走';
      hint = '等岚回到港口西侧，找她领取星章';
    } else if (lan.canTalk(hero.node) && !map) {
      if (lan.line) {
        task = '岚   ' + lan.line;
        hint = '巡港员   /   夺回星章      X 结束交谈';
        cta = lan.lastLine ? '接任务  E' : '继续  E';
      } else if (lan.behavior.quest === 'ready') {
        task = '岚   这枚星章，送给你！';
        hint = '支线完成，领取巡港星章';
        cta = '领取  E';
      } else if (lan.behavior.quest === 'failed') {
        task = '岚   我们再试一次吧';
        hint = '接战后按 F 助攻，别让岚独自作战';
        cta = '再战  E';
      } else if (!picked.size) {
        task = '和巡港员岚交谈';
        hint = '可选支线  /  也可前往两岛收集风印';
        cta = '交谈  E';
      } else {
        hint = 'E 与岚交谈    Q 查看地图';
        cta = '交谈  E';
      }
    }
    const questHint = story.hint();
    if (questHint && (!map || story.open)) [task, hint, cta, actionId] = questHint;
    if (session.playing && atGate() && !story.open && !lan.line) {
      hint = `耐久 ${gate.hp}/3    J 击打    G 修复    T 关闸`;
    }
    if (t < until && !lan.line && !story.open) task = notice;
    if (menu) {
      const continuing = gate.hp < 3 || picked.size > 0 || lan.behavior.quest !== 'available' || lan.line !== null;
      task = complete() ? '灯塔已点亮' : continuing ? '继续海岛之旅' : '收集风印，点亮北岬灯塔';
      hint = 'WASD 或方向键移动    E 互动    Q 地图';
      cta = complete() ? '再出发  R' : continuing ? '继续  空格' : '出发  空格';
    } else if (phase === 'paused') {
      task = '旅程暂停';
      hint = '空格继续    R 清空存档并重新开始';
      cta = '继续  空格';
    } else if (complete()) {
      task = '北岬的灯，亮了！';
      hint =
        (story.completed() ? story.ending() : lan.behavior.reward ? '巡港星章已获得' : '信使安全抵达') +
        '    海贝 ' +
        goals.get('shells') +
        ' / 3';
      cta = '再出发  R';
    }
    hud(
      phase,
      menu ? '风灯群岛' : region,
      task,
      saved ? hint : '存档不可用，本次进度仅在内存中',
      cta,
      map,
      lan,
      actionId,
    );
  }
  level.onTick(({ delta }) => {
    if (session.phase !== 'paused' && !story.open) t += delta;
    if (session.playing && !story.open && !lan.line) {
      const held = (action: string) => Number(game.input.held(action));
      const dx = held('right') - held('left'),
        dz = held('down') - held('up');
      const speed = 6 / Math.max(1, Math.hypot(dx, dz));
      body.move(dx * speed, dz * speed);
      if (dx || dz) hero.unit.rotation.y = Math.atan2(dx, dz);
      hero.unit.position.y = dx || dz ? Math.abs(Math.sin(12 * t)) * 0.12 : 0;
      for (const { id, kind, icon, pos, radius } of pickups) {
        if (picked.has(id) || !near(pos.x, pos.z, radius)) continue;
        picked.add(id);
        icon.visible = false;
        goals.advance(kind);
        game.audio.play('pickup');
        save();
        if (!story.battle) say(kind === 'wind' ? '获得风印！' : '捡到一枚珊瑚贝');
      }
      if (raising && !gateLock() && gate.lift(delta)) opened();
      if (near(messenger.node.position.x, messenger.node.position.z, 7) || !gate.open) {
        route.update(delta);
      } else if (route.status !== 'arrived') say('信使在等你，回到北桥附近');
      messenger.unit.rotation.y = route.status === 'moving' ? Math.PI : 0;
    } else body.move(0, 0);
  });
  // Region labels and the follow camera must see the committed player pose.
  level.afterStep(({ delta }) => present(delta));
  present();
});
session.ready();
try {
  game.levels.go('isles');
} catch (error) {
  if (
    !['TIDE_NPC_SAVE', 'TIDE_RPG_SAVE', 'TIDE_PARTY_SAVE', 'TIDE_WORLD_SAVE'].includes(
      (error as { code?: string })?.code ?? '',
    )
  )
    throw error;
  // Keep the existing main quest if an old side quest cannot be restored.
  game.load({ version: 2, progress: goals.snapshot(), data: null });
  saved = false;
  game.levels.go('isles');
}
game.start();
