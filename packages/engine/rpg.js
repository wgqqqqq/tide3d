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

// Keep definitions separate from the state written by level.persist().
export class RPG {
  #items = new Map();
  #skills = new Map();
  #quests = new Map();
  #coins;
  #bag = new Map();
  #equipment = new Map();
  #cooldowns = new Map();
  #progress = new Map();
  #lastTrade = 0;

  constructor(options = {}) {
    const { coins = 0, items = {}, skills = {}, quests = [] } = record(options, 'RPG options');
    this.#coins = integer(coins, 'coins');
    for (const [id, item] of Object.entries(record(items, 'items'))) {
      const { name = id, price, slot, power = 0 } = record(item, 'item');
      if (price !== undefined) integer(price, 'price', 1);
      if (slot !== undefined) text(slot, 'slot');
      if (slot === undefined && power !== 0) throw TypeError('Item power requires a slot');
      this.#items.set(text(id, 'item ID'), { name, price, slot, power: integer(power, 'power') });
    }
    for (const [id, skill] of Object.entries(record(skills, 'skills'))) {
      const { name = id, power, cooldown = 0, requires } = record(skill, 'skill');
      if (!Number.isFinite(cooldown) || cooldown < 0) throw RangeError('Invalid cooldown');
      const ticks = integer(Math.ceil(cooldown * 60), 'cooldown');
      if (requires !== undefined && !lookup(this.#items, requires, 'item').slot)
        throw TypeError('Skill requires an equippable item');
      this.#skills.set(text(id, 'skill ID'), {
        name,
        power: integer(power, 'skill power', 1),
        ticks,
        requires,
      });
    }
    if (!Array.isArray(quests)) throw TypeError('Expected a quest chain');
    for (const quest of quests) {
      const { id, title = id, target = 1, reward = {} } = record(quest, 'quest');
      if (this.#quests.has(text(id, 'quest ID'))) throw TypeError('Duplicate quest ' + id);
      const { coins = 0, items = {} } = record(reward, 'reward');
      const loot = Object.entries(record(items, 'reward items'));
      for (const [item, count] of loot) {
        const gear = lookup(this.#items, item, 'item').slot;
        integer(count, 'reward count', 1, gear ? 1 : Number.MAX_SAFE_INTEGER);
      }
      this.#quests.set(id, {
        title,
        target: integer(target, 'target', 1),
        coins: integer(coins, 'reward coins'),
        loot,
      });
      this.#progress.set(id, 0);
    }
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

  count(id) {
    lookup(this.#items, id, 'item');
    return this.#bag.get(id) ?? 0;
  }
  #change(id, amount, cost = 0) {
    const item = lookup(this.#items, id, 'item');
    const next = (this.#bag.get(id) ?? 0) + amount;
    if (next < 0 || (item.slot && (next > 1 || this.equipped(item.slot) === id))) return false;
    if (cost > this.#coins) return false;
    integer(next, 'quantity');
    this.#coins = integer(this.#coins - cost, 'coins');
    if (next) this.#bag.set(id, next);
    else this.#bag.delete(id);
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
    const { price } = lookup(this.#items, id, 'item');
    integer(quantity, 'quantity', 1);
    if (sequence !== undefined && integer(sequence, 'trade sequence', 1) <= this.#lastTrade)
      return false;
    if (price === undefined || (!buying && price === 1)) return false;
    const total = integer((buying ? price : Math.floor(price / 2)) * quantity, 'trade value');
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
  advance(id, amount = 1) {
    const { target, coins, loot } = lookup(this.#quests, id, 'quest');
    integer(amount, 'amount', 1);
    if (this.current !== id) return false;
    const next = Math.min(this.progress(id) + amount, target);
    if (next === target) {
      const balance = integer(this.#coins + coins, 'coins');
      const bag = new Map(this.#bag);
      for (const [item, count] of loot) {
        // Already-owned unique gear satisfies a grant without duplicating it.
        if (this.#items.get(item).slot && bag.has(item)) continue;
        bag.set(item, integer(this.count(item) + count, 'quantity'));
      }
      this.#coins = balance;
      this.#bag = bag;
    }
    this.#progress.set(id, next);
    return true;
  }
  snapshot() {
    return {
      version: 1,
      coins: this.#coins,
      items: Object.fromEntries(this.#bag),
      equipment: Object.fromEntries(this.#equipment),
      cooldowns: Object.fromEntries(this.#cooldowns),
      quests: Object.fromEntries(this.#progress),
      lastTrade: this.#lastTrade,
    };
  }

  restore(state) {
    const { version, coins, items, equipment, cooldowns, quests, lastTrade } = record(
      state,
      'checkpoint',
    );
    if (version !== 1) throw RangeError('Unsupported RPG checkpoint version');
    integer(coins, 'coins');
    integer(lastTrade, 'trade sequence');
    const bag = new Map(Object.entries(record(items, 'inventory')));
    const slots = new Map(Object.entries(record(equipment, 'equipment')));
    const timers = new Map(Object.entries(record(cooldowns, 'cooldowns')));
    const progress = new Map(Object.entries(record(quests, 'quests')));
    for (const [id, count] of bag) {
      const gear = lookup(this.#items, id, 'item').slot;
      integer(count, 'quantity', 1, gear ? 1 : Number.MAX_SAFE_INTEGER);
    }
    for (const [slot, id] of slots) {
      if (!bag.has(id) || this.#items.get(id).slot !== slot)
        throw RangeError('Invalid equipped item');
    }
    this.#power(slots);
    for (const [id, ticks] of timers) {
      integer(ticks, 'remaining ticks', 1, lookup(this.#skills, id, 'skill').ticks);
    }
    if (progress.size !== this.#quests.size) throw RangeError('Quest chain mismatch');
    let locked = false;
    for (const [id, quest] of this.#quests) {
      const value = integer(progress.get(id), 'progress for ' + id, 0, locked ? 0 : quest.target);
      if (value < quest.target) locked = true;
    }
    // No live state changes until every cross-reference has been checked.
    this.#bag = bag;
    this.#equipment = slots;
    this.#cooldowns = timers;
    this.#progress = progress;
    this.#coins = coins;
    this.#lastTrade = lastTrade;
  }
}
