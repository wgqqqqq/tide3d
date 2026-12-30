import * as T from '@tide3d/three';
import { Game, levels, streamCells, type Level } from '@tide3d/engine';
import type { Settlement, SettlementStats } from '@tide3d/engine/kits';
import { HarbourBoard } from '../nightport/board';
import { amber, aqua, box, ochre } from '../nightport/port';

export const population = 100;
export function setup(id: string, fov = 54) {
  const scene = new T.Scene(),
    renderer = new T.WebGLRenderer();
  renderer.toneMapping = T.ACESFilmicToneMapping;
  const camera = new T.PerspectiveCamera(fov, 1.6, 0.12, 500);
  const resize = () => {
    const width = Math.floor(Math.min(innerWidth, innerHeight * camera.aspect));
    renderer.setSize(width, Math.floor(width / camera.aspect));
  };
  resize();
  addEventListener('resize', resize);
  document.body.appendChild(renderer.domElement);
  const game = new Game({
    systems: [levels],
    scene,
    renderer,
    camera,
    saveKey: id + '.v2.' + population,
    keys: {
      KeyW: 'up',
      KeyA: 'left',
      KeyS: 'down',
      KeyD: 'right',
      KeyM: 'map',
      KeyF: 'region',
      KeyH: 'hire',
      KeyC: 'close',
      KeyP: 'checkpoint',
      KeyR: 'restart',
      KeyN: 'workers',
    },
  });
  return { game, scene, camera };
}

type Shift = {
  title: string;
  source: string;
  input: string;
  product: string;
  storm: string;
  controls: string;
  fee: number;
  freight: number;
  target: number;
  depot: [number, number, number];
  origin: [number, number, number];
  draw: (s: SettlementStats, away: boolean) => void;
};

export function shift(level: Level, game: Game, model: Settlement, ui: T.Scene, view: Shift) {
  const board = level.own(new HarbourBoard(ui));
  const initial = () => ({
    away: false,
    awayGoods: 0,
    lastDelivery: 0,
    start: 0,
    won: 0,
    rounds: 0,
  });
  let run = initial(),
    due = false,
    checkpoint = 0,
    workers = false;
  level.persist('journey', {
    save: () => ({ ...run }),
    restore: (data: typeof run) => {
      if (
        data.lastDelivery !== model.stats.delivered ||
        data.awayGoods > data.lastDelivery ||
        data.start > model.stats.produced
      )
        throw Error('Shift and cargo checkpoint disagree');
      run = { ...data };
      checkpoint = model.stats.tick;
    },
  });
  let closed = model.stats.blocked;
  level.onInput('region', () => {
    run.away = !run.away;
  });
  level.onInput('workers', () => {
    workers = !workers;
  });
  level.onInput('hire', () => {
    model.hire();
    due = true;
  });
  level.onInput('checkpoint', () => {
    due = true;
  });
  level.onInput('close', () => {
    if (!model.stats.blocked) model.closeFor(1080);
  });
  level.onInput('restart', () => {
    model.reset();
    closed = false;
    run = initial();
    workers = false;
    due = true;
  });

  // Only the currently visited warehouse is mounted. No inventory lives on the meshes.
  let pile: T.Group;
  const cells = level.own(
    streamCells(
      1,
      0,
      (i) => {
        pile = new T.Group();
        pile.name = i ? 'source-bin' : 'factory-bin';
        pile.position.set(...(i ? view.origin : view.depot));
        for (let n = 0; n < 24; n++)
          box(
            pile,
            n % 4 ? ochre : i ? aqua : amber,
            (n % 4) * 0.43,
            Math.floor(n / 8) * 0.44,
            Math.floor((n % 8) / 4) * 0.44,
            0.4,
            0.4,
            0.4,
          );
        game.scene.add(pile);
        return pile;
      },
      (group) => group.removeFromParent(),
    ),
  );
  level.onTick(() => {
    const s = model.stats;
    if (s.tick % 1800 === 120 && !s.blocked) model.closeFor(1080);
    if (s.blocked && !closed) run.start = s.produced;
    if (!s.blocked && closed) {
      run.rounds++;
      if (s.produced - run.start >= view.target) run.won++;
      due = true;
    }
    closed = s.blocked;
    if (run.away) run.awayGoods += s.delivered - run.lastDelivery;
    run.lastDelivery = s.delivered;
    cells.update(+run.away, 0);
    pile.children.forEach((item, i) => {
      item.visible = i < (run.away ? s.reserve : s.stock);
    });
    view.draw(s, run.away);
    if (due || s.tick % 900 === 0) {
      game.save();
      checkpoint = s.tick;
      due = false;
    }
    const route = s.blocked ? view.storm + ' ' + Math.ceil(s.remaining / 60) + 'S' : 'OPEN';
    const status = s.stalled
      ? 'HALTED'
      : s.inTransit
        ? 'CARGO ' + s.inTransit
        : s.starvedTicks
          ? 'RESUMED'
          : 'WORKING';
    const count = s.produced - run.start;
    const goal = s.blocked
      ? 'GOAL ' + count + '/' + view.target + ' ' + view.product
      : run.rounds
        ? 'SAVED ' + run.won + '/' + run.rounds + ' SHIFTS'
        : 'GOAL ' + view.target + ' IN STORM';
    const help = s.hired
      ? 'BYPASS READY / ' + s.spent + ' CR'
      : 'H BYPASS ' + view.fee + ' + ' + view.freight + '/TRIP';
    board.paint(
      [
        run.away ? view.source : view.title,
        route + ' / ' + status,
        run.away
          ? view.input + ' ' + s.reserve + ' / SENT ' + s.delivered
          : view.input + ' ' + s.stock + ' / ' + view.product + ' ' + s.produced,
        s.credits + ' CR  /  ' + s.population + ' CREW',
        goal,
        help,
      ],
      workers
        ? 'GATHER ' +
            s.gatherers +
            '   SHIP ' +
            s.carriers +
            '   MAKE ' +
            s.makers +
            '   IDLE ' +
            s.idle +
            '   TRUST ' +
            s.trust +
            '   N BACK'
        : checkpoint > 0 && s.tick - checkpoint < 50
          ? 'CHECKPOINT SAVED  /  ' + checkpoint + '   -   ' + help
          : view.controls +
            'F ' +
            (run.away ? 'RETURN' : 'SOURCE') +
            '   H HIRE   N CREW   C STORM   P SAVE   R RESET',
      s.stalled,
    );
    game.scene.userData.supply = { ...s, ...run, ...cells.stats, checkpoint, workers };
  });
}
