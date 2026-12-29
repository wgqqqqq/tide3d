import { Shipping } from './shipping.js';
// Stable names are resolved once. The hot path sends two integer commands
// per network and receives the workforce and all factory summaries together.
const defaults = { stock: 4, input: 2, output: 1, period: 60, price: 8, batch: 8 };
function integer(n, min, max, field) {
  if (!Number.isInteger(n) || n < min || n > max) throw RangeError('Invalid logistics ' + field);
  return n;
}
function read(a, ids) {
  if (a.length !== 22 + ids.length * 9) throw Error('Invalid logistics report');
  const factories = ids.map((id, i) => {
    const j = 22 + i * 9;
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
    tick: a[0],
    population: a[1],
    gatherers: a[2],
    carriers: a[3],
    makers: a[4],
    idle: a[5],
    changes: a[6],
    cooperations: a[7],
    trust: a[8],
    decisions: a[9],
    checksum: a[10],
    waiting: a[11],
    credits: a[12],
    spent: a[13],
    reserve: a[14],
    extracted: a[15],
    remaining: a[16],
    blocked: a[16] > 0,
    priority: ids[a[17]] ?? null,
    shipment:
      a[18] < 0
        ? null
        : Object.freeze({ id: ids[a[18]], quantity: a[19], elapsed: a[20], duration: a[21] }),
    factories: Object.freeze(factories),
  });
}
export class Logistics extends Shipping {
  constructor(
    { population = 100, seed = 1, credits = 60, travel = 120, freight = 2, factories, ...extra },
    saved,
  ) {
    integer(population, 1, 65536, 'population');
    integer(seed, 0, 0xffffffff, 'seed');
    if (Object.keys(extra).length)
      throw TypeError('Unknown logistics option ' + Object.keys(extra)[0]);
    if (!Array.isArray(factories) || factories.length < 1 || factories.length > 64)
      throw RangeError('Expected 1–64 factories');
    const plans = factories.map(({ id, ...settings }) => {
      if (typeof id !== 'string' || !id || id !== id.trim()) throw TypeError('Invalid factory ID');
      for (const [key, v] of Object.entries(settings)) {
        if (!Object.hasOwn(defaults, key)) throw TypeError('Unknown factory option ' + key);
        integer(v, key === 'stock' || key === 'price' ? 0 : 1, 1_000_000, key);
      }
      return { id, ...defaults, ...settings };
    });
    const ids = plans.map((p) => p.id);
    if (new Set(ids).size !== plans.length) throw TypeError('Duplicate factory ID');
    const config = JSON.stringify({
      factories: plans,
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
