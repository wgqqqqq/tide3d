import { Shipping, siteIndex } from './shipping.js';

const defaults = { stock: 0, target: 8, produce: 0, consume: 0, period: 60, cash: 10_000 };
const decisions = ['hold', 'buy', 'sell'];

function read(a, plan) {
  const start = 9 + plan.sites.length * 13;
  if (a[0] !== 2 || a.length !== start + plan.carriers.length * 8)
    throw Error('Invalid trade report');
  const sites = plan.sites.map(({ id, target }, i) => {
    const j = 9 + i * 13;
    if (!Number.isInteger(a[j + 9]) || !decisions[a[j + 9]]) throw Error('Invalid trade decision');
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
  const carriers = Array.from({ length: plan.carriers.length }, (_, id) => {
    const j = start + id * 8;
    return Object.freeze({
      id,
      from: sites[a[j]].id,
      to: sites[a[j + 1]].id,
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
    priority: sites[siteIndex(a[8], sites.length)]?.id ?? null,
    sites: Object.freeze(sites),
    carriers: Object.freeze(carriers),
  });
}

function integer(value, min, max, key) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw RangeError('Invalid trade ' + key);
  return value;
}

export class Trade extends Shipping {
  constructor(
    {
      sites,
      carriers,
      price = 6,
      capacity = 4,
      travel = 180,
      freight = 2,
      credits = 240,
      ...extra
    },
    saved,
  ) {
    if (Object.keys(extra).length) throw TypeError('Unknown trade option ' + Object.keys(extra)[0]);
    if (!Array.isArray(sites) || sites.length < 2 || sites.length > 64)
      throw RangeError('Expected 2–64 sites');
    const plan = {
      price: integer(price, 2, 1_000_000, 'price'),
      capacity: integer(capacity, 1, 1_000_000, 'capacity'),
      travel: integer(travel, 1, 1_000_000, 'travel'),
      freight: integer(freight, 0, 1_000_000, 'freight'),
      credits: integer(credits, 0, 1_000_000, 'credits'),
      sites: Array.from(sites, ({ id, limit, ...settings }) => {
        if (typeof id !== 'string' || !id || id.trim() !== id) throw TypeError('Invalid site ID');
        for (const [k, v] of Object.entries(settings)) {
          if (!Object.hasOwn(defaults, k)) throw TypeError('Unknown site option ' + k);
          integer(v, k === 'target' || k === 'period' ? 1 : 0, 1_000_000, k);
        }
        const site = { id, ...defaults, ...settings };
        return {
          ...site,
          limit: integer(limit === undefined ? site.target * 3 : limit, 0, 3_000_000, 'limit'),
        };
      }),
    };
    const ids = plan.sites.map((p) => p.id);
    if (new Set(ids).size !== ids.length) throw TypeError('Duplicate site ID');
    if (!Array.isArray(carriers) || carriers.length < 1 || carriers.length > 64)
      throw RangeError('Expected 1–64 carrier origins');
    plan.carriers = Array.from(carriers, (origin) => {
      if (!ids.includes(origin)) throw RangeError('Unknown carrier origin');
      return origin;
    });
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
