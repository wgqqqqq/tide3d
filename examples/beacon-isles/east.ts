import type { Game, Level, NavGrid } from '@tide3d/engine';
import { addParty, addEscort, type RPG, type WorldClock } from '@tide3d/engine/kits';
import type { Object3D } from '@tide3d/three';
import { traveller } from './art';
import { birds } from './roost';
import { origin } from './world';

// Choices are immutable for this playthrough. Both routes use the same island,
// with independent combat and escort state owned by the level.
export function eastIsland(
  game: Game<'audio'>,
  level: Level,
  grid: NavGrid,
  hero: Object3D,
  rpg: RPG,
  clock: WorldClock,
  enabled: () => boolean,
  save: () => void,
  say: (s: string) => void,
) {
  const zone = level.zone('mill', hero, { center: [15, 0], radius: 4.7, exitRadius: 5.1, enabled });
  const route = () => rpg.choice('east');
  const active = () => rpg.current === 'east';
  const hunting = () => active() && route() === 'hunt';
  const rescue = () => active() && route() === 'rescue';
  const art = birds(level, hero);
  const scout = traveller(true);
  scout.node.position.set(11, 0, -1);
  const finish = () => {
    if (!rpg.advance('east')) return;
    clock.setWeather('clear');
    const hunt = route() === 'hunt';
    rpg.equip(hunt ? 'plume' : 'bell');
    say(hunt ? '雷鸟退散！获得雷羽披风' : '幼鸟平安归港！获得风铃');
    game.audio.play('win');
    save();
  };
  const battle = addParty(level, 'mill', {
    grid,
    origin,
    enabled,
    deploy: hunting,
    engage: () => zone.inside,
    allies: [
      {
        id: 'lyn',
        role: 'damage',
        object: scout.node,
        hp: 32,
        damage: 3,
        range: 2.8,
        cooldown: 0.85,
        speed: 5,
        rally: [12, -1],
      },
    ],
    enemies: [{ id: 'thunder', object: art.thunder, hp: 74, damage: 4, range: 3, cooldown: 1 }],
    onHits(hits, state) {
      art.hit(hits);
      game.audio.play(hits.some((h) => h.from === 'player') ? 'jump' : 'hit');
      if (state.status === 'won') finish();
      else save();
    },
  });
  const walk = addEscort(level, 'fledgling', art.chick, {
    leader: hero,
    grid,
    origin,
    destination: [1, 1],
    speed: 4.7,
    radius: 4.6,
    enabled: () => enabled() && rescue(),
    onArrive: finish,
  });
  function choose(id: 'hunt' | 'rescue') {
    if (!rpg.choose('east', id)) return false;
    clock.advanceTo(17.5);
    clock.setWeather('storm');
    game.audio.play('portal');
    save();
    return true;
  }
  return {
    choose,
    battle,
    route,
    active,
    hunting,
    rescue,
    get near() {
      return zone.inside;
    },
    get status() {
      return walk.status;
    },
    interact() {
      if (!zone.inside) return false;
      if (hunting() && battle.retry()) {
        save();
        return true;
      }
      if (rescue() && walk.status === 'idle') {
        if (walk.start()) {
          game.audio.play('switch');
          save();
        } else say('走近磨坊旁的金色幼鸟');
        return true;
      }
      return false;
    },
    animate(t: number, delta: number) {
      art.chick.visible = rescue() || (route() === 'rescue' && walk.status === 'arrived');
      art.animate(t, enabled() ? delta : 0, rpg.equipped('back'), rpg.equipped('ring') === 'ring');
    },
    snapshot: () => ({
      route: route(),
      mill: zone.inside,
      east: battle.snapshot(),
      escort: walk.snapshot(),
    }),
  };
}
