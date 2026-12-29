import { inventoryBinding } from './inventory.js';

const text = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) throw TypeError('Expected a non-empty ' + label);
  return value;
};
function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw RangeError('Invalid ' + label);
  return value;
}
function record(value, label) {
  if (
    !value ||
    typeof value !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw TypeError('Expected a record for ' + label);
  return value;
}
function lookup(catalog, id, label) {
  if (!catalog.has(id)) throw RangeError('Unknown ' + label + ' ' + id);
  return catalog.get(id);
}

function identifiers(values, catalog, label) {
  if (!Array.isArray(values)) throw TypeError('Expected saved ' + label + ' IDs');
  const ids = new Set();
  for (const id of values) {
    lookup(catalog, id, label);
    if (ids.has(id)) throw RangeError('Duplicate ' + label);
    ids.add(id);
  }
  return ids;
}

// Keep definitions separate from the state written by level.persist().
export class RPG {
  #items = new Map();
  #skills = new Map();
  #quests = new Map();
  #drops = new Map();
  #levels;
  #xp = 0;
  #learned = new Set();
  #looted = new Set();
  #choices = new Map();
  #coins;
  #stock;
  #gear = new Set();
  #equipment = new Map();
  #cooldowns = new Map();
  #progress = new Map();
  #lastTrade = 0;

  constructor(options = {}) {
    const {
      coins = 0,
      inventory,
      items = {},
      skills = {},
      quests = [],
      levels = [],
      drops = {},
    } = record(options, 'RPG options');
    this.#coins = integer(coins, 'coins');
    this.#stock = inventoryBinding(inventory);
    if (!Array.isArray(levels)) throw TypeError('Expected XP thresholds');
    this.#levels = [];
    for (const xp of levels)
      this.#levels.push(integer(xp, 'XP threshold', (this.#levels.at(-1) ?? 0) + 1));
    for (const [id, item] of Object.entries(record(items, 'items'))) {
      const { name = id, price, slot, power = 0 } = record(item, 'item');
      if (price !== undefined) integer(price, 'price', 1);
      const sellPrice =
        item.sellPrice === undefined
          ? Math.floor((price ?? 0) / 2)
          : integer(item.sellPrice, 'sell price');
      if (slot !== undefined) text(slot, 'slot');
      if (slot === undefined && power !== 0) throw TypeError('Item power requires a slot');
      this.#items.set(text(id, 'item ID'), {
        name,
        price,
        sellPrice,
        slot,
        power: integer(power, 'power'),
      });
    }
    for (const [id, skill] of Object.entries(record(skills, 'skills'))) {
      const {
        name = id,
        power,
        cooldown = 0,
        requires,
        prerequisite,
        cost = prerequisite === undefined ? 0 : 1,
      } = record(skill, 'skill');
      if (!Number.isFinite(cooldown) || cooldown < 0) throw RangeError('Invalid cooldown');
      const ticks = integer(Math.ceil(cooldown * 60), 'cooldown');
      if (requires !== undefined && !lookup(this.#items, requires, 'item').slot)
        throw TypeError('Skill requires an equippable item');
      this.#skills.set(text(id, 'skill ID'), {
        name,
        power: integer(power, 'skill power', 1),
        ticks,
        requires,
        prerequisite,
        cost: integer(cost, 'skill cost', prerequisite === undefined ? 0 : 1),
      });
    }
    // References may point forward. Check the whole tree once, without recursion.
    const checked = new Set();
    for (const id of this.#skills.keys()) {
      const path = new Set();
      let current = id;
      while (current !== undefined && !checked.has(current)) {
        if (path.has(current)) throw TypeError('Cyclic prerequisite for ' + current);
        path.add(current);
        current = lookup(this.#skills, current, 'skill').prerequisite;
      }
      for (const skill of path) checked.add(skill);
    }
    for (const [id, reward] of Object.entries(record(drops, 'drops'))) {
      this.#drops.set(text(id, 'drop ID'), this.#reward(reward));
    }
    if (!Array.isArray(quests)) throw TypeError('Expected a quest chain');
    for (const quest of quests) {
      const { id, title = id, target = 1, reward = {}, choices } = record(quest, 'quest');
      if (this.#quests.has(text(id, 'quest ID'))) throw TypeError('Duplicate quest ' + id);
      const paths = new Map();
      if (choices !== undefined) {
        for (const [key, choice] of Object.entries(record(choices, 'choices'))) {
          const { reward = {} } = record(choice, 'choice');
          paths.set(text(key, 'choice ID'), this.#reward(reward));
        }
        if (!paths.size) throw TypeError('Expected at least one choice');
      }
      this.#quests.set(id, {
        title,
        target: integer(target, 'target', 1),
        reward: this.#reward(reward),
        paths,
      });
      this.#progress.set(id, 0);
    }
  }

  #reward(reward) {
    const { coins = 0, xp = 0, items = {} } = record(reward, 'reward');
    const loot = Object.entries(record(items, 'reward items'));
    for (const [item, count] of loot) {
      const gear = lookup(this.#items, item, 'item').slot;
      integer(count, 'reward count', 1, gear ? 1 : Number.MAX_SAFE_INTEGER);
    }
    return { coins: integer(coins, 'reward coins'), xp: integer(xp, 'reward XP'), loot };
  }
  // Commit the common reward and the selected branch together, including XP.
  #grant(rewards) {
    let coins = this.#coins,
      xp = this.#xp;
    const gear = new Set(this.#gear);
    const grants = new Map();
    for (const reward of rewards) {
      coins = integer(coins + reward.coins, 'coins');
      xp = integer(xp + reward.xp, 'XP');
      for (const [item, count] of reward.loot) {
        if (this.#items.get(item).slot) gear.add(item);
        else grants.set(item, integer((grants.get(item) ?? 0) + count, 'quantity'));
      }
    }
    this.inventory.grant(Object.fromEntries(grants));
    this.#coins = coins;
    this.#xp = xp;
    this.#gear = gear;
  }
  loot(id) {
    if (this.looted(id)) return false;
    this.#grant([this.#drops.get(id)]);
    this.#looted.add(id);
    return true;
  }
  looted(id) {
    lookup(this.#drops, id, 'drop');
    return this.#looted.has(id);
  }

  #level(xp) {
    const next = this.#levels.findIndex((threshold) => xp < threshold);
    return (next < 0 ? this.#levels.length : next) + 1;
  }
  get level() {
    return this.#level(this.#xp);
  }
  get xp() {
    return this.#xp;
  }
  gainXP(amount) {
    const before = this.level;
    this.#xp = integer(this.#xp + integer(amount, 'XP gain', 1), 'XP');
    return this.level - before;
  }
  #points(xp, learned) {
    let remaining = this.#level(xp) - 1;
    for (const id of learned) remaining -= this.#skills.get(id).cost;
    return integer(remaining, 'skill points');
  }
  get points() {
    return this.#points(this.#xp, this.#learned);
  }
  #known(id, learned) {
    return !lookup(this.#skills, id, 'skill').cost || learned.has(id);
  }
  learned(id) {
    return this.#known(id, this.#learned);
  }
  learn(id) {
    const { cost, prerequisite } = lookup(this.#skills, id, 'skill');
    if (this.learned(id) || cost > this.points || (prerequisite && !this.learned(prerequisite)))
      return false;
    this.#learned.add(id);
    return true;
  }

  get coins() {
    return this.#coins;
  }
  get current() {
    for (const id of this.#quests.keys()) if (!this.complete(id)) return id;
    return null;
  }
  #power(slots) {
    let power = 0;
    for (const id of slots.values()) power += this.#items.get(id).power;
    return integer(power, 'equipped power');
  }
  get power() {
    return this.#power(this.#equipment);
  }

  get inventory() {
    return this.#stock.inventory;
  }
  count(id) {
    return lookup(this.#items, id, 'item').slot
      ? Number(this.#gear.has(id))
      : this.inventory.count(id);
  }
  #change(id, amount, cost = 0) {
    const { slot } = lookup(this.#items, id, 'item');
    if (cost > this.#coins) return false;
    const coins = integer(this.#coins - cost, 'coins');
    if (slot) {
      // A unique piece of gear is never available as a recipe ingredient.
      if (Math.abs(amount) !== 1 || this.#gear.has(id) === amount > 0 || this.equipped(slot) === id)
        return false;
      if (amount > 0) this.#gear.add(id);
      else this.#gear.delete(id);
    } else if (amount > 0) this.inventory.grant({ [id]: amount });
    else if (!this.inventory.spend({ [id]: -amount })) return false;
    this.#coins = coins;
    return true;
  }
  give(id, quantity = 1) {
    return this.#change(id, integer(quantity, 'quantity', 1));
  }
  use(id, quantity = 1) {
    integer(quantity, 'quantity', 1);
    return !lookup(this.#items, id, 'item').slot && this.#change(id, -quantity);
  }
  #trade(id, quantity, sequence, buying) {
    const { price, sellPrice } = lookup(this.#items, id, 'item');
    integer(quantity, 'quantity', 1);
    if (sequence !== undefined && integer(sequence, 'trade sequence', 1) <= this.#lastTrade)
      return false;
    const unit = buying ? price : sellPrice;
    if (!unit) return false;
    const total = integer(unit * quantity, 'trade value');
    if (!this.#change(id, buying ? quantity : -quantity, buying ? total : -total)) return false;
    if (sequence !== undefined) this.#lastTrade = sequence;
    return true;
  }
  buy(id, quantity = 1, sequence) {
    return this.#trade(id, quantity, sequence, true);
  }
  sell(id, quantity = 1, sequence) {
    return this.#trade(id, quantity, sequence, false);
  }
  equip(id) {
    const { slot } = lookup(this.#items, id, 'item');
    if (!slot || !this.count(id) || this.equipped(slot) === id) return false;
    const slots = new Map(this.#equipment).set(slot, id);
    this.#power(slots);
    this.#equipment = slots;
    return true;
  }
  equipped(slot) {
    return this.#equipment.get(text(slot, 'slot')) ?? null;
  }
  unequip(slot) {
    return this.#equipment.delete(text(slot, 'slot'));
  }
  cooldown(id) {
    lookup(this.#skills, id, 'skill');
    return this.#cooldowns.get(id) ?? 0;
  }
  cast(id) {
    const { power, ticks, requires } = lookup(this.#skills, id, 'skill');
    if (
      !this.learned(id) ||
      this.cooldown(id) ||
      (requires && this.equipped(this.#items.get(requires).slot) !== requires)
    )
      return 0;
    const hit = integer(power + this.power, 'skill damage');
    if (ticks) this.#cooldowns.set(id, ticks);
    return hit;
  }
  step() {
    for (const [id, ticks] of this.#cooldowns) {
      if (ticks === 1) this.#cooldowns.delete(id);
      else this.#cooldowns.set(id, ticks - 1);
    }
  }
  progress(id) {
    return lookup(this.#progress, id, 'quest');
  }
  complete(id) {
    return this.progress(id) === this.#quests.get(id).target;
  }
  choice(id) {
    lookup(this.#quests, id, 'quest');
    return this.#choices.get(id) ?? null;
  }
  choose(id, choice) {
    const { paths } = lookup(this.#quests, id, 'quest');
    lookup(paths, choice, 'choice');
    if (this.current !== id || this.#choices.has(id)) return false;
    this.#choices.set(id, choice);
    return true;
  }
  advance(id, amount = 1) {
    const { target, reward, paths } = lookup(this.#quests, id, 'quest');
    integer(amount, 'amount', 1);
    const selected = paths.get(this.#choices.get(id));
    if (this.current !== id || (paths.size && !selected)) return false;
    const next = Math.min(this.progress(id) + amount, target);
    if (next === target) this.#grant(selected ? [reward, selected] : [reward]);
    this.#progress.set(id, next);
    return true;
  }
  snapshot() {
    return {
      version: 3,
      xp: this.xp,
      level: this.level,
      points: this.points,
      learned: [...this.#learned],
      looted: [...this.#looted],
      choices: Object.fromEntries(this.#choices),
      coins: this.#coins,
      gear: [...this.#gear],
      inventory: this.#stock.snapshot(),
      equipment: Object.fromEntries(this.#equipment),
      cooldowns: Object.fromEntries(this.#cooldowns),
      quests: Object.fromEntries(this.#progress),
      lastTrade: this.#lastTrade,
    };
  }

  restore(state) {
    const { version, coins, equipment, cooldowns, quests, lastTrade, inventory } = record(
      state,
      'checkpoint',
    );
    if (version !== 3) throw RangeError('Unsupported RPG checkpoint version');
    const xp = integer(state.xp, 'XP');
    const learned = identifiers(state.learned, this.#skills, 'skill');
    const looted = identifiers(state.looted, this.#drops, 'drop');
    const choices = new Map(Object.entries(record(state.choices, 'choices')));
    if (state.level !== this.#level(xp) || state.points !== this.#points(xp, learned))
      throw RangeError('Invalid level or skill points');
    for (const id of learned) {
      const { cost, prerequisite } = this.#skills.get(id);
      if (!cost || (prerequisite && !this.#known(prerequisite, learned)))
        throw RangeError('Invalid learned skill ' + id);
    }
    integer(coins, 'coins');
    integer(lastTrade, 'trade sequence');
    const gear = identifiers(state.gear, this.#items, 'gear');
    const slots = new Map(Object.entries(record(equipment, 'equipment')));
    const timers = new Map(Object.entries(record(cooldowns, 'cooldowns')));
    const progress = new Map(Object.entries(record(quests, 'quests')));
    for (const id of gear)
      if (!this.#items.get(id).slot) throw RangeError('Expected equippable gear');
    for (const [slot, id] of slots) {
      if (!gear.has(id) || this.#items.get(id).slot !== slot)
        throw RangeError('Invalid equipped item');
    }
    this.#power(slots);
    for (const [id, ticks] of timers) {
      if (!this.#known(id, learned)) throw RangeError('Cooldown on an unlearned skill');
      integer(ticks, 'remaining ticks', 1, this.#skills.get(id).ticks);
    }
    for (const [id, choice] of choices)
      lookup(lookup(this.#quests, id, 'quest').paths, choice, 'choice');
    if (progress.size !== this.#quests.size) throw RangeError('Quest chain mismatch');
    let locked = false;
    for (const [id, quest] of this.#quests) {
      const value = integer(progress.get(id), 'progress for ' + id, 0, locked ? 0 : quest.target);
      if (locked && choices.has(id)) throw RangeError('Choice on a locked quest');
      if (value > 0 && quest.paths.size && !choices.has(id))
        throw RangeError('Missing quest choice ' + id);
      if (value < quest.target) locked = true;
    }
    // No live state changes until every cross-reference has been checked.
    this.#stock.restore(inventory);
    this.#gear = gear;
    this.#equipment = slots;
    this.#cooldowns = timers;
    this.#progress = progress;
    this.#xp = xp;
    this.#learned = learned;
    this.#looted = looted;
    this.#choices = choices;
    this.#coins = coins;
    this.#lastTrade = lastTrade;
  }
}
