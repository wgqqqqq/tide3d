// An opt-in patrol / pursue / return policy. The application owns presentation
// (including whether to hide a defeated model), inventory and quest rewards.
import { Encounter } from './encounter.js';

const text = (s) => typeof s === 'string' && s.trim();
export function huntQuest({
  title,
  enemy,
  reward,
  combat,
  onEvent = () => {},
  onDefeated = () => {},
}) {
  if (
    !text(title) ||
    !text(reward) ||
    !enemy?.isObject3D ||
    typeof onEvent !== 'function' ||
    typeof onDefeated !== 'function'
  )
    throw TypeError('Expected title, enemy, reward and optional hunt callbacks');
  return (actor) => {
    const { object, cellSize, near } = actor;
    if (
      enemy === object ||
      enemy.parent !== actor.root ||
      !actor.inBounds([enemy.position.x, enemy.position.z])
    )
      throw TypeError('Expected a distinct enemy in the level root on the navigation grid');
    const rules = {
      hp: 10,
      damage: 2,
      cooldown: 0.75,
      enemyHp: 8,
      enemyDamage: 1,
      enemyCooldown: 1,
      range: cellSize * 1.15,
      assistDamage: 2,
      assistRange: cellSize * 3,
      ...combat,
    };
    if (!Number.isFinite(rules.assistRange) || rules.assistRange <= 0)
      throw RangeError('Expected a positive assist range');
    let battle = new Encounter(rules);
    let quest = 'available',
      returning = false,
      helper;
    const reset = (saved) => {
      const next = new Encounter(rules, saved);
      battle.dispose();
      battle = next;
    };

    return {
      kind: 'hunt',
      get quest() {
        return quest;
      },
      get hp() {
        return battle.hp;
      },
      get maxHp() {
        return rules.hp;
      },
      get enemyHp() {
        return battle.enemyHp;
      },
      get maxEnemyHp() {
        return rules.enemyHp;
      },
      get reward() {
        return quest === 'completed' ? reward : null;
      },
      get state() {
        if (quest === 'failed') return 'defeated';
        if (returning) return 'returning';
        if (quest === 'active') return battle.status;
        if (quest === 'ready') return 'idle';
        return undefined;
      },
      get interaction() {
        if (returning || quest === 'active' || quest === 'completed') return 'disabled';
        return quest === 'available' ? 'dialogue' : 'immediate';
      },
      interact() {
        if (!actor.active() || this.interaction === 'disabled') return;
        if (quest === 'ready') {
          quest = 'completed';
          onEvent({ type: 'reward' });
          return;
        }
        const retry = quest === 'failed';
        if (retry) reset();
        quest = 'active';
        actor.stop();
        onEvent({ type: retry ? 'retry' : 'accept' });
      },
      assist(player) {
        if (!actor.active() || quest !== 'active' || !near(player, enemy, rules.assistRange))
          return false;
        helper = player;
        return true;
      },
      pause() {
        helper = undefined;
      },
      step(delta) {
        const player = helper;
        helper = undefined;
        if (returning) {
          if (actor.move(actor.home, delta)) returning = false;
          return true;
        }
        if (quest !== 'active') return quest === 'ready' || quest === 'failed';
        if (enemy.parent !== object.parent) return true;
        const pos = enemy.position,
          here = object.position;
        const contact = near(object, enemy, rules.range);
        if (contact) {
          actor.stop();
          object.rotation.y = Math.atan2(pos.x - here.x, pos.z - here.z);
        } else actor.move([pos.x, pos.z], delta);
        const assist = !!player && near(player, enemy, rules.assistRange);
        const damage = battle.step(
          contact ? Math.hypot(here.x - pos.x, here.z - pos.z) : Number.MAX_VALUE,
          assist,
        );
        const won = battle.status === 'won',
          lost = battle.status === 'lost';
        if (won) {
          quest = 'ready';
          returning = true;
          onDefeated(true);
        }
        if (lost) quest = 'failed';
        if (damage.hit || damage.counter || damage.assist) onEvent({ type: 'attack', ...damage });
        if (actor.active() && (won || lost)) onEvent({ type: won ? 'victory' : 'defeat' });
        return true;
      },
      inspect() {
        return {
          title,
          quest,
          reward: this.reward,
          hp: this.hp,
          maxHp: this.maxHp,
          enemyHp: this.enemyHp,
          maxEnemyHp: this.maxEnemyHp,
        };
      },
      save() {
        return { quest, returning, battle: battle.snapshot() };
      },
      restore(s) {
        const statuses = {
          available: ['chasing'],
          active: ['chasing', 'fighting'],
          ready: ['won'],
          failed: ['lost'],
          completed: ['won'],
        };
        if (
          !Object.hasOwn(statuses, s?.quest) ||
          !statuses[s.quest].includes(s.battle?.status) ||
          typeof s.returning !== 'boolean' ||
          (s.returning && s.quest !== 'ready')
        )
          throw RangeError('Invalid hunt checkpoint');
        reset(s.battle);
        quest = s.quest;
        returning = s.returning;
        helper = undefined;
        onDefeated(battle.enemyHp === 0);
      },
      dispose() {
        helper = undefined;
        battle.dispose();
      },
    };
  };
}
