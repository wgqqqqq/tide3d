import assert from 'node:assert/strict';
import test from 'node:test';
import { Inventory } from './inventory.js';
import { RPG } from './rpg.js';

const copy = (store) => JSON.parse(JSON.stringify(store.snapshot()));

test('costs are atomic and independent accounts never share a seed object', () => {
  const seed = { wood: 4, ore: 2 };
  const a = new Inventory(seed),
    b = new Inventory(seed);
  seed.wood = 0;
  assert.deepEqual(a.snapshot(), b.snapshot());
  assert.equal(a.has({ wood: 4, ore: 3 }), false);
  assert.equal(
    a.spend({ wood: 4, ore: 3 }, () => assert.fail('insufficient funds')),
    false,
  );
  assert.equal(a.count('wood'), 4);
  assert.ok(a.spend({ wood: 4, ore: 2 }));
  assert.equal(a.count('wood'), 0);
  assert.deepEqual(a.snapshot().amounts, {});
  assert.equal(b.count('wood'), 4);
  const snapshot = copy(b);
  snapshot.amounts.ore = 10;
  assert.equal(b.count('ore'), 2);
  for (const bad of [null, [], { ' ': 1 }, { ore: -2 }, { ore: 0.5 }, { wood: Infinity }]) {
    const before = b.snapshot();
    assert.throws(() => b.restore({ ...snapshot, amounts: bad }));
    assert.throws(() => b.grant(bad));
    assert.throws(() => b.spend(bad));
    assert.deepEqual(b.snapshot(), before);
  }
});

test('one transfer sequence per source, including after a round trip through JSON', () => {
  const shop = new Inventory({ cloth: 5, dye: 2 });
  const tailors = new Inventory({ dye: Number.MAX_SAFE_INTEGER });
  const order = { cloth: 2, dye: 1 };
  const before = [copy(shop), copy(tailors)];
  assert.throws(() => shop.transferTo(tailors, order, 7), /overflow/);
  assert.throws(() => shop.transferTo(shop, order, 7), TypeError);
  assert.throws(() => shop.transferTo(tailors, order, 0), RangeError);
  assert.equal(shop.transferTo(tailors, { cloth: 1, dye: 4 }, 7), false);
  assert.deepEqual([copy(shop), copy(tailors)], before);
  tailors.spend({ dye: Number.MAX_SAFE_INTEGER });
  assert.ok(shop.transferTo(tailors, order, 7));
  const next = new Inventory();
  next.restore(copy(shop));
  assert.equal(next.transferTo(tailors, order, 7), false);
  assert.equal(next.transferTo(new Inventory(), order, 6), false);
  assert.ok(next.transferTo(tailors, order, 8));
  assert.deepEqual(next.snapshot().amounts, { cloth: 1 });
  assert.deepEqual(tailors.snapshot().amounts, { cloth: 4, dye: 2 });
  const saved = copy(next);
  assert.throws(() => next.restore({ ...saved, lastTransfer: -1 }), TypeError);
  assert.deepEqual(next.snapshot(), saved);
});

test('synchronous effects cannot reenter a store through either side of a transfer', () => {
  const a = new Inventory({ bolt: 4 }),
    b = new Inventory({ bolt: 2 });
  const before = [copy(a), copy(b)];
  for (const effect of [
    () => a.grant({ bolt: 1 }),
    () => a.restore(before[0]),
    () => a.transferTo(b, { bolt: 1 }),
    () => b.transferTo(a, { bolt: 1 }),
    () => a.spend({ bolt: 1 }),
    () => {
      throw Error('failed mount');
    },
    () => Promise.resolve(),
  ]) {
    assert.throws(() => a.spend({ bolt: 3 }, effect));
    assert.deepEqual([copy(a), copy(b)], before);
  }
  let disposed = false;
  assert.throws(() =>
    a.grant({ bolt: Number.MAX_SAFE_INTEGER }, () => {
      disposed = true;
    }),
  );
  assert.equal(disposed, false);
  assert.equal(a.spend({ bolt: 3 }), true);
});

test('RPG borrows stackable goods without making gear consumable or overwriting its owner on restore', () => {
  const inventory = new Inventory({ fabric: 2 });
  const options = {
    inventory,
    items: { fabric: { price: 5 }, shield: { slot: 'hand', price: 3 } },
    quests: [{ id: 'earn', reward: { items: { fabric: 3, shield: 1 }, coins: 2 } }],
  };
  const rpg = new RPG(options);
  assert.equal(rpg.inventory, inventory);
  assert.ok(rpg.advance('earn'));
  assert.equal(inventory.count('fabric'), 5);
  assert.ok(rpg.equip('shield'));
  assert.equal(inventory.spend({ shield: 1 }), false);
  assert.equal(rpg.sell('shield'), false);
  assert.equal(rpg.equipped('hand'), 'shield');
  assert.equal(rpg.count('shield'), 1);
  const save = copy(rpg);
  assert.equal(save.inventory, null);
  assert.ok(inventory.spend({ fabric: 4 }));
  const resumed = new RPG(options);
  resumed.restore(save);
  assert.equal(resumed.count('fabric'), 1);
  assert.equal(resumed.advance('earn'), false);
  assert.equal(resumed.equipped('hand'), 'shield');
  const other = new RPG({ ...options, inventory: { fabric: 8 } });
  assert.throws(() => other.restore(save), /ownership/);
  assert.throws(() => rpg.restore(copy(other)), /ownership/);
  assert.equal(other.count('fabric'), 8);
  assert.equal(resumed.count('fabric'), 1);
});

test('an owner restores its original store in place and rejects cross-reference errors before committing', () => {
  const station = new RPG({
    items: { battery: {}, scanner: { slot: 'tool' } },
    drops: { starter: { items: { battery: 1 } } },
  });
  const shared = station.inventory;
  assert.ok(station.loot('starter'));
  const first = copy(station);
  assert.ok(shared.spend({ battery: 1 }));
  assert.throws(() => station.restore({ ...first, equipment: { tool: 'scanner' } }));
  assert.equal(shared.count('battery'), 0);
  station.restore(first);
  assert.equal(station.inventory, shared);
  assert.equal(shared.count('battery'), 1);
  assert.equal(station.loot('starter'), false);
});
