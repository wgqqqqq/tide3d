import { Shipping } from './shipping.js';

const defaults = { stock: 0, target: 8, produce: 0, consume: 0, period: 60, cash: 10_000 };
const decisions = ['hold', 'buy', 'sell'];

function read(a, plan) {
  const start = 9 + plan.islands.length * 13;
  if (a[0] !== 1 || a.length !== start + plan.ships * 8) throw Error('Invalid trade report');
  const islands = plan.islands.map(({ id, target }, i) => {
    const j = 9 + i * 13;
    return Object.freeze({
      id,
      target,
      stock: a[j],
      price: a[j + 1],
      incoming: a[j + 2],
      delivered: a[j + 3],
      consumed: a[j + 4],
      produced: a[j + 5],
      shortage: a[j + 6],
      orders: a[j + 7],
      cash: a[j + 8],
      decision: decisions[a[j + 9]],
      sold: a[j + 10],
      reserved: a[j + 11],
      volume: a[j + 12],
    });
  });
  const ships = Array.from({ length: plan.ships }, (_, id) => {
    const j = start + id * 8;
    return Object.freeze({
      id,
      from: islands[a[j]].id,
      to: islands[a[j + 1]].id,
      quantity: a[j + 2],
      elapsed: a[j + 3],
      duration: plan.travel,
      active: a[j] !== a[j + 1],
      trips: a[j + 4],
      spent: a[j + 5],
      earned: a[j + 6],
      profit: a[j + 6] - a[j + 5],
      price: a[j + 7],
    });
  });
  return Object.freeze({
    tick: a[1],
    credits: a[2],
    profit: a[4] - a[3],
    spent: a[3],
    earned: a[4],
    delivered: a[5],
    decisions: a[6],
    remaining: a[7],
    blocked: a[7] > 0,
    priority: islands[a[8]]?.id ?? null,
    islands: Object.freeze(islands),
    ships: Object.freeze(ships),
  });
}

function integer(value, min, max, key) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw RangeError('Invalid trade ' + key);
  return value;
}

export class Trade extends Shipping {
  constructor(
    { islands, ships = 3, capacity = 4, travel = 180, freight = 2, credits = 240, ...extra },
    saved,
  ) {
    if (Object.keys(extra).length) throw TypeError('Unknown trade option ' + Object.keys(extra)[0]);
    if (!Array.isArray(islands) || islands.length < 2 || islands.length > 64)
      throw RangeError('Expected 2–64 islands');
    const plan = {
      ships: integer(ships, 1, 64, 'ships'),
      capacity: integer(capacity, 1, 1_000_000, 'capacity'),
      travel: integer(travel, 1, 1_000_000, 'travel'),
      freight: integer(freight, 0, 1_000_000, 'freight'),
      credits: integer(credits, 0, 1_000_000, 'credits'),
      islands: islands.map(({ id, ...settings }) => {
        if (typeof id !== 'string' || !id || id.trim() !== id) throw TypeError('Invalid island ID');
        for (const [k, v] of Object.entries(settings)) {
          if (!Object.hasOwn(defaults, k)) throw TypeError('Unknown island option ' + k);
          integer(v, k === 'target' || k === 'period' ? 1 : 0, 1_000_000, k);
        }
        return { id, ...defaults, ...settings };
      }),
    };
    const ids = plan.islands.map((p) => p.id);
    if (new Set(ids).size !== ids.length) throw TypeError('Duplicate island ID');
    const config = JSON.stringify(plan);
    super(
      ids,
      (host, data) => {
        if (!host?.createTrade) throw Error('TIDE_MISSING_TRADE: rebuild the game host');
        return host.createTrade(config, data);
      },
      (a) => read(a, plan),
      saved,
    );
  }
}
