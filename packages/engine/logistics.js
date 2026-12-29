import { Shipping, siteIndex } from './shipping.js';
// Stable names are resolved once. The hot path sends two integer commands
// per network and receives the workforce and all site summaries together.
const defaults = { stock: 4, input: 2, output: 1, period: 60, price: 8, batch: 8, rank: 0 };
function integer(n, min, max, field) {
  if (!Number.isInteger(n) || n < min || n > max) throw RangeError('Invalid logistics ' + field);
  return n;
}
function read(a, ids) {
  if (a[0] !== 2 || a.length !== 23 + ids.length * 9) throw Error('Invalid logistics report');
  const sites = ids.map((id, i) => {
    const j = 23 + i * 9;
    return Object.freeze({
      id,
      stock: a[j],
      produced: a[j + 1],
      consumed: a[j + 2],
      delivered: a[j + 3],
      orders: a[j + 4],
      starvedTicks: a[j + 5],
      makers: a[j + 6],
      stalled: !!a[j + 7],
      queued: !!a[j + 8],
    });
  });
  return Object.freeze({
    tick: a[1],
    population: a[2],
    gatherers: a[3],
    carriers: a[4],
    makers: a[5],
    idle: a[6],
    changes: a[7],
    cooperations: a[8],
    trust: a[9],
    decisions: a[10],
    checksum: a[11],
    waiting: a[12],
    credits: a[13],
    spent: a[14],
    reserve: a[15],
    extracted: a[16],
    remaining: a[17],
    blocked: a[17] > 0,
    priority: ids[siteIndex(a[18], ids.length)] ?? null,
    shipment:
      siteIndex(a[19], ids.length) === -1
        ? null
        : Object.freeze({ id: ids[a[19]], quantity: a[20], elapsed: a[21], duration: a[22] }),
    sites: Object.freeze(sites),
  });
}
export class Logistics extends Shipping {
  constructor(
    {
      population = 100,
      seed = 1,
      credits = 60,
      travel = 120,
      freight = 2,
      sites,
      capacity,
      burst = 2,
      ...extra
    },
    saved,
  ) {
    integer(population, 1, 65536, 'population');
    integer(seed, 0, 0xffffffff, 'seed');
    if (Object.keys(extra).length)
      throw TypeError('Unknown logistics option ' + Object.keys(extra)[0]);
    if (!Array.isArray(sites) || sites.length < 1 || sites.length > 64)
      throw RangeError('Expected 1–64 sites');
    const plans = Array.from(sites, ({ id, ...settings }) => {
      if (typeof id !== 'string' || !id || id !== id.trim()) throw TypeError('Invalid site ID');
      for (const [key, v] of Object.entries(settings)) {
        if (!Object.hasOwn(defaults, key)) throw TypeError('Unknown site option ' + key);
        integer(v, key === 'stock' || key === 'price' || key === 'rank' ? 0 : 1, 1_000_000, key);
      }
      return { id, ...defaults, ...settings };
    });
    const ids = plans.map((p) => p.id);
    if (new Set(ids).size !== plans.length) throw TypeError('Duplicate site ID');
    const fullLoad = Math.max(...plans.map((p) => p.batch));
    const config = JSON.stringify({
      capacity: integer(
        capacity === undefined ? fullLoad * 2 : capacity,
        fullLoad,
        2_000_000,
        'capacity',
      ),
      burst: integer(burst, 0, 255, 'burst'),
      sites: plans,
      credits: integer(credits, 0, 1_000_000, 'credits'),
      travel: integer(travel, 1, 1_000_000, 'travel'),
      freight: integer(freight, 0, 1_000_000, 'freight'),
    });
    super(
      ids,
      (host, data) => {
        if (!host?.createLogistics) throw Error('TIDE_MISSING_LOGISTICS: rebuild the game host');
        return host.createLogistics(population, seed, config, data);
      },
      (a) => read(a, ids),
      saved,
    );
  }
}
