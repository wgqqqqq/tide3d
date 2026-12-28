import { test } from 'node:test';
import assert from 'node:assert/strict';
import { androidTarget, batterySample, iosTargets, select, validateReport } from './devices.mjs';

test('virtual Android transports cannot satisfy --physical', () => {
  const props = { 'ro.product.model': 'Pixel', 'ro.hardware': 'phone' };
  const get = (key) => props[key] ?? '';
  const phone = androidTarget('usb1 device', get);
  assert.equal(select([phone], 'usb1', true).kind, 'physical');
  assert.equal(androidTarget('emulator-5554 device', get).kind, 'emulator');
  props['ro.boot.qemu'] = '1';
  const emulator = androidTarget('localhost:5555 device', get);
  assert.throws(() => select([emulator], emulator.id, true), /physical/);
  assert.throws(() => select([phone], 'usb', false), /exact ID/);
  assert.equal(androidTarget('usb1 unauthorized').kind, 'unknown');
});

test('devicectl simulator duplicates and unavailable physical phones stay out of runs', () => {
  const hardwareProperties = { platform: 'iOS', udid: 'phone', reality: 'physical' };
  const devices = iosTargets([
    { hardwareProperties: { ...hardwareProperties, reality: 'simulated' } },
    {
      hardwareProperties,
      connectionProperties: { pairingState: 'paired', tunnelState: 'unavailable' },
      deviceProperties: { name: 'Private device name' },
    },
  ]);
  assert.equal(devices.length, 1);
  assert(!JSON.stringify(devices).includes('Private'));
  assert.throws(() => select(devices, 'phone', true), /unavailable/);
});

test('battery temperature uses tenths of a degree while missing counters remain null', () => {
  assert.deepEqual(
    batterySample('  temperature: 315\n level: 80\n scale: 200', 'Thermal Status: 0'),
    {
      batteryC: 31.5,
      batteryPercent: 40,
      thermalStatus: 0,
    },
  );
  assert.deepEqual(batterySample('', ''), {
    batteryC: null,
    batteryPercent: null,
    thermalStatus: null,
  });
});

function replay(name, modes, frames) {
  return {
    name,
    backend: 'Metal',
    debug: false,
    rotation: 1,
    passes: modes.map((mode) => ({
      mode,
      batches: Array(8).fill(2),
      cpu: Array(frames).fill(1),
    })),
  };
}
test('complex scene exports require two complete Auto passes for the named replay', () => {
  const target = { platform: 'ios' };
  for (const scene of ['sponza', 'actor_parade', 'world_stream']) {
    const report = replay(scene, ['auto', 'auto'], 32);
    assert.deepEqual(validateReport(report, target, scene, '1'), ['auto']);
    assert.throws(() => validateReport(report, target, scene, '2'), /rotation/);
    assert.throws(() => validateReport(report, target, 'other_scene'));
    report.passes[1].batches.pop();
    assert.throws(() => validateReport(report, target, scene));
  }
});

test('original examples keep rotation order and reject nonfinite samples', () => {
  const scene = 'lights_dynamic';
  const report = replay(scene, ['direct', 'gpu', 'auto', 'auto', 'gpu', 'direct'], 96);
  const target = { platform: 'ios' };
  assert.deepEqual(validateReport(report, target, scene), ['auto', 'direct', 'gpu']);
  report.passes[0].cpu[0] = Infinity;
  assert.throws(() => validateReport(report, target, scene));
});
