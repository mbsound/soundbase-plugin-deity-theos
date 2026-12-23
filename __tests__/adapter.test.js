// The plugin surface against the in-plugin simulators (no hardware):
// discoverDevices -> createMonitoringAdapter -> open -> state -> setProperty -> close.
//   node --test __tests__/adapter.test.js

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as adapter from '../adapter.js';

const CONFIG = { simulate: true, bluetooth: false, refreshIntervalMs: 500 };
let devices;

before(async () => { devices = await adapter.discoverDevices(CONFIG); });
after(async () => { await adapter.discoverDevices({ simulate: false, bluetooth: false }); });

async function opened(id) {
  const mon = adapter.createMonitoringAdapter(devices.find((x) => x.id === id), CONFIG);
  const state = new Map();
  mon.onState = (k, v) => state.set(k, v);
  const info = await mon.open();
  return { mon, state, info };
}

test('one simulated unit per product', () => {
  assert.equal(devices.length, 7);
  assert.ok(devices.every((d) => d.id.startsWith('sim:') && d.product.startsWith('plugin:deity-theos/')));
});

test('nothing is listed with simulation off and no Bluetooth', async () => {
  assert.deepEqual(await adapter.discoverDevices({ simulate: false, bluetooth: false }), []);
  devices = await adapter.discoverDevices(CONFIG);
});

describe('transmitter (DBTX)', () => {
  let mon, state, info;
  before(async () => { ({ mon, state, info } = await opened('sim:dbtx')); });
  after(async () => { await mon.close(); });

  test('reports a full card on open', () => {
    assert.equal(info.channelCount, 1);
    assert.equal(info.identity.model, 'DBTX');
    assert.deepEqual(state.get('connection'), { connected: true });
    assert.equal(state.get('channelName').channels[1], 'DBTX');
    assert.equal(state.get('frequency').channels[1], 562);
    assert.equal(state.get('mute').channels[1], false);
    assert.equal(state.get('x.deity-theos.rf').channels[1], 4);
    assert.equal(state.get('x.deity-theos.af').channels[1], 30);
    assert.equal(state.get('x.deity-theos.powerText').channels[1], '25 mW');
    assert.equal(state.get('x.deity-theos.lowcutText').channels[1], 'LC Off');
    assert.equal(state.get('x.deity-theos.gainText').channels[1], 'Gain 12');
    assert.deepEqual(state.get('battery').channels[1], { bars: 2, barCount: 5, charging: false, lifetimeInMinutes: 330 });
    assert.equal(state.get('x.deity-theos.usbPower').channels[1], false);
    assert.equal(state.get('x.deity-theos.firmware'), '1.2');
  });

  test('settings are drop-downs with the unit\'s own choices and limits', () => {
    const by = Object.fromEntries(info.properties.map((p) => [p.id, p]));
    assert.deepEqual(by.rfPower.value, { type: 'enum', options: ['10 mW', '25 mW', '50 mW'] });
    assert.deepEqual(by.lowcut.value.options, ['Off', '75 Hz', '100 Hz', '150 Hz']);
    assert.equal(by.sleep.value.options[0], 'Awake');
    assert.deepEqual(by.frequency.value, { type: 'number', step: 0.1, unit: 'MHz', min: 550, max: 608 });
    assert.deepEqual(by.gain.value, { type: 'number', min: 0, max: 30, step: 3 });
    assert.equal(by.channelName.value.maxLength, 7);
  });

  test('each setting is applied and reported back', async () => {
    const set = (propertyId, value) => mon.setProperty({ propertyId, channelIndex: 1, value });
    await set('frequency', 577.4); assert.equal(state.get('frequency').channels[1], 577.4);
    await set('mute', true); assert.equal(state.get('mute').channels[1], true);
    await set('rfPower', '50 mW'); assert.equal(state.get('x.deity-theos.rfPower').channels[1], '50 mW');
    await set('lowcut', '100 Hz'); assert.equal(state.get('x.deity-theos.lowcutText').channels[1], 'LC 100 Hz');
    await set('gain', 22); assert.equal(state.get('x.deity-theos.gain').channels[1], 21);
    await set('sleep', '60 min'); assert.equal(state.get('x.deity-theos.asleep').channels[1], true);
    await set('sleep', 'Awake'); assert.equal(state.get('x.deity-theos.asleep').channels[1], false);
    await set('channelName', 'Boom 1'); assert.equal(state.get('channelName').channels[1], 'Boom 1');
  });

  test('a value outside the limits is clamped, a wrong one refused', async () => {
    await mon.setProperty({ propertyId: 'frequency', channelIndex: 1, value: 100 });
    assert.equal(state.get('frequency').channels[1], 550);
    await assert.rejects(() => mon.setProperty({ propertyId: 'rfPower', value: '3 W' }), /does not take/);
    await assert.rejects(() => mon.setProperty({ propertyId: 'nope', value: 1 }), /unknown property/);
  });
});

describe('receiver (D4RX)', () => {
  let mon, state, info;
  before(async () => { ({ mon, state, info } = await opened('sim:d4rx')); });
  after(async () => { await mon.close(); });

  test('four channels, each with its own readings', () => {
    assert.equal(info.channelCount, 4);
    assert.equal(state.get('deviceName'), 'D4RX');
    assert.deepEqual(Object.keys(state.get('frequency').channels), ['1', '2', '3', '4']);
    assert.equal(state.get('channelName').channels[3], 'CH 3');
    assert.deepEqual(Object.values(state.get('x.deity-theos.rf').channels), [4, 3, 2, 1]);
    assert.equal(state.get('x.deity-theos.outputText').channels[1], 'RX1');
    assert.equal(state.get('x.deity-theos.channelOff').channels[2], false);
    assert.deepEqual(Object.keys(state.get('battery').channels), ['1', '2', '3']);
    assert.equal(state.get('x.deity-theos.noPair').channels[4], true);
  });

  test('channel settings go to the channel asked for', async () => {
    await mon.setProperty({ propertyId: 'frequency', channelIndex: 3, value: 601.5 });
    assert.equal(state.get('frequency').channels[3], 601.5);
    assert.notEqual(state.get('frequency').channels[1], 601.5);
    await mon.setProperty({ propertyId: 'channelOn', channelIndex: 2, value: false });
    assert.equal(state.get('x.deity-theos.channelOff').channels[2], true);
    await mon.setProperty({ propertyId: 'outputMode', channelIndex: 4, value: 'RX1+RX2' });
    assert.equal(state.get('x.deity-theos.outputText').channels[4], 'RX1+RX2');
    await mon.setProperty({ propertyId: 'gain', channelIndex: 1, value: -4 });
    assert.equal(state.get('x.deity-theos.gainText').channels[1], 'Gain -4');
    await mon.setProperty({ propertyId: 'deviceName', value: 'Bag A' });
    assert.equal(state.get('deviceName'), 'Bag A');
  });

  test('transmitter-only settings are refused', async () => {
    await assert.rejects(() => mon.setProperty({ propertyId: 'mute', channelIndex: 1, value: true }), /unknown property/);
  });
});

test('a unit added by hand needs an address, and Bluetooth turned on', async () => {
  const none = adapter.createMonitoringAdapter({ id: 'manual:x', product: 'plugin:deity-theos/dbtx', config: {} }, { bluetooth: false });
  await assert.rejects(() => none.open(), /twelve hexadecimal digits/);
  const off = adapter.createMonitoringAdapter({ id: 'manual:y', product: 'plugin:deity-theos/dbtx', config: { address: 'A4:C1:38:00:10:01' } }, { bluetooth: false });
  await assert.rejects(() => off.open(), /turned off/);
});
