// node --experimental-strip-types --test examples/nightport/operations.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { newPort, book, settle, upgrade, upgradeCost } from './operations.ts';

test('the ledger survives unloading and never bills a voyage twice', () => {
  const port = newPort();
  const fleet = { tick: 120, deliveries: 4, detours: 0 };
  upgrade(port);
  assert.equal(port.credits, 0);
  assert.equal(port.level, 2);
  upgrade(port);
  assert.equal(port.level, 2);
  settle(port, fleet, false);
  const saved = JSON.parse(JSON.stringify(port));
  settle(saved, fleet, true);
  assert.equal(saved.credits, 32);
  assert.equal(saved.awayDeliveries, 4);
  assert.throws(() => settle(saved, { ...fleet, deliveries: 2 }, true), /checkpoint/);
});

test('pilot bonus needs a new detour and eight deliveries in time, surviving save and restart', () => {
  const port = newPort();
  const atStart = { tick: 50, deliveries: 0, detours: 7 };
  book(port, atStart);
  book(port, atStart);
  assert.equal(port.credits, 40);
  settle(port, { ...atStart, tick: 100, deliveries: 8 }, true);
  assert.equal(port.contracts, 0);
  const restored = JSON.parse(JSON.stringify(port));
  const atDeadline = { tick: 1250, deliveries: 8, detours: 8 };
  settle(restored, atDeadline, false);
  settle(restored, atDeadline, false);
  assert.equal(restored.contracts, 1);
  assert.equal(restored.credits, 252);
  settle(port, { ...atDeadline, tick: 1251 }, false);
  assert.equal(port.credits, 72);
  assert.equal(port.contract, null);
});

test('crane upgrades cap at four and only affect subsequent arrivals', () => {
  const port = newPort();
  settle(port, { tick: 20, deliveries: 512, detours: 0 }, true);
  for (let i = 0; i < 4; i++) upgrade(port);
  assert.equal(upgradeCost(port), 0);
  assert.equal(port.level, 4);
  assert.equal(port.credits, 80 + 512 * 4 - 80 - 320 - 720);
  settle(port, { tick: 21, deliveries: 513, detours: 0 }, true);
  assert.equal(port.credits, 80 + 512 * 4 - 80 - 320 - 720 + 16);
});
