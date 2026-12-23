// The Bluetooth path end to end with a stand-in for the bridge (no radio):
// discovery from advertisements, connecting, joining, takeover, diagnostics.
//   node --test __tests__/bluetooth.test.js

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SB_DEITY_THEOS_MOCK = '1';
const adapter = await import('../adapter.js');

const CONFIG = { bluetooth: true, refreshIntervalMs: 500 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function discover(config = CONFIG) {
  for (let i = 0; i < 40; i++) {
    const found = await adapter.discoverDevices(config);
    if (found.length >= 2) return found;
    await sleep(100);
  }
  return adapter.discoverDevices(config);
}

function monitor(device, config) {
  const mon = adapter.createMonitoringAdapter(device, config);
  const state = new Map();
  mon.onState = (k, v) => state.set(k, v);
  return { mon, state };
}

describe('units heard over Bluetooth', () => {
  let devices;
  before(async () => { devices = await discover(); });
  after(async () => { await adapter.discoverDevices({ bluetooth: false }); });

  test('each is listed with its model, name and address', () => {
    assert.deepEqual(devices.map((d) => d.id).sort(), ['ble:a4c138000101', 'ble:a4c138000102']);
    const tx = devices.find((d) => d.id === 'ble:a4c138000101');
    assert.equal(tx.product, 'plugin:deity-theos/dbtx');
    assert.equal(tx.name, 'Boom (DBTX)');
    assert.deepEqual(tx.transport, { kind: 'bluetooth', address: 'A4:C1:38:00:01:01' });
    assert.equal(devices.find((d) => d.id === 'ble:a4c138000102').product, 'plugin:deity-theos/d2rx');
  });

  test('a unit in no network is joined and controlled', async () => {
    const { mon, state } = monitor(devices.find((d) => d.id === 'ble:a4c138000101'), CONFIG);
    const info = await mon.open();
    assert.equal(info.identity.model, 'DBTX');
    assert.equal(state.get('channelName').channels[1], 'Boom');
    await mon.setProperty({ propertyId: 'frequency', channelIndex: 1, value: 590.5 });
    assert.equal(state.get('frequency').channels[1], 590.5);
    await mon.close();
  });

  test('once joined it is recognised again', async () => {
    await sleep(400);          // the unit now advertises its new network
    const { mon, state } = monitor(devices.find((d) => d.id === 'ble:a4c138000101'), CONFIG);
    await mon.open();
    assert.equal(state.get('frequency').channels[1], 590.5);
    await mon.close();
  });

  test('a unit in another network is refused, with what to do about it', async () => {
    const { mon } = monitor(devices.find((d) => d.id === 'ble:a4c138000102'), CONFIG);
    await assert.rejects(() => mon.open(), /another network.*Take over/s);
  });

  test('with takeover on it is removed from that network and joined', async () => {
    const lines = [];
    const error = console.error;
    console.error = (text) => lines.push(String(text));
    const { mon, state } = monitor(devices.find((d) => d.id === 'ble:a4c138000102'), { ...CONFIG, takeOver: true, diagnosticLogging: true });
    try {
      const info = await mon.open();
      assert.equal(info.channelCount, 2);
      assert.equal(state.get('deviceName'), 'Bag RX');
      assert.deepEqual(Object.keys(state.get('frequency').channels), ['1', '2']);
    } finally {
      console.error = error;
      await mon.close();
    }
    const sent = lines.filter((l) => / tx /.test(l)).map((l) => l.split(' tx ')[1]);
    assert.equal(sent[0], 'a0065152539c');                       // identify with the network it advertised
    assert.ok(sent[1].startsWith('a209515253000102'));           // delete from that network
    assert.equal(sent[2], 'a006ffffffa3');                       // identify as a unit in no network
    assert.ok(sent[3].startsWith('a10a000102000102' + '01'));    // join the unit's own network as node 1
    assert.ok(lines.some((l) => / rx b8/.test(l)));
  });

  test('a unit that is not in range says so', async () => {
    const { mon } = monitor({ id: 'ble:a4c1380009ff', product: 'plugin:deity-theos/dbtx' }, CONFIG);
    await assert.rejects(() => mon.open(), /not in Bluetooth range/);
  });
});
