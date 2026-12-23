// The driver against a simulated unit: joining, reading, each write.
//   node --test __tests__/driver.test.js

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeTheos } from '../driver/fake/fake-theos.js';
import { TheosDriver, openTcp, networkFor } from '../driver/driver.js';
import * as P from '../driver/protocol.js';

const FAST = { pacingMs: 5, timeoutMs: 400 };
const hex = (b) => Buffer.from(b).toString('hex');

async function unit(opts) {
  const fake = createFakeTheos(opts);
  const port = await fake.listen();
  const driver = new TheosDriver(openTcp({ port }), { mac: fake.mac, ...FAST });
  return { fake, driver };
}

describe('transmitter', () => {
  let fake, d;
  before(async () => { ({ fake, driver: d } = await unit({ kind: 'transmitter', name: 'Boom' })); await d.connect(); });
  after(async () => { d.close(); await fake.close(); });

  test('a unit in no network is identified, then joined as node 1', () => {
    assert.equal(hex(fake.state.network), hex(networkFor(fake.mac)));
    assert.equal(fake.state.nodeId, 1);
    const types = fake.frames.map((f) => f[0]);
    assert.deepEqual(types.slice(0, 3), [P.Type.IDENTIFY, P.Type.IDENTIFY, P.Type.JOIN]);
    assert.equal(hex(fake.frames[1]), 'a006ffffffa3');
  });

  test('reads capabilities and state', async () => {
    await d.readConfig();
    assert.deepEqual(d.frequencyRange, { min: 550, max: 608 });
    assert.deepEqual(d.config.wts2.rfPowers, [10, 25, 50]);
    await d.readGeneral(); await d.readStatus(); await d.readLevels(); await d.readWireless();
    assert.equal(d.live.general.firmware, '1.2');
    assert.equal(d.live.general2.name, 'Boom');
    assert.equal(d.live.wts1.get(0).frequencyCode, 5800);
    assert.equal(d.live.wts2.rfPowerMw, 25);
  });

  test('frequency: written as a new block with the channel index, clamped to the limits', async () => {
    await d.setFrequency(0, 591.3);
    assert.equal(fake.state.channels[0].frequencyCode, 5913);
    assert.equal(d.live.wts1.get(0).frequencyCode, 5913);
    const write = fake.frames.filter((f) => f[0] === P.Type.DATA && (f[8] & 0x80)).at(-1);
    assert.deepEqual([...write.subarray(9, 11)], [0x22, 0x00]);       // mask 8704
    await d.setFrequency(0, 900);
    assert.equal(fake.state.channels[0].frequencyCode, 6080);
  });

  test('mute sends the last block back with the switch changed', async () => {
    await d.setMute(true);
    assert.equal(fake.state.channels[0].onOff.mute, true);
    assert.equal(fake.state.channels[0].frequencyCode, 6080);
    assert.equal(d.live.wts1.get(0).onOff.mute, true);
    await d.setMute(false);
    assert.equal(fake.state.channels[0].onOff.mute, false);
  });

  test('gain, RF power, low cut, sleep, name', async () => {
    await d.setGain(0, 18); assert.equal(fake.state.channels[0].gain, 18);
    await d.setGain(0, 99); assert.equal(fake.state.channels[0].gain, 30);
    await d.setGain(0, 13); assert.equal(fake.state.channels[0].gain, 12);
    await d.setRfPower(50); assert.equal(fake.state.rfPowerMw, 50);
    await d.setLowcut(75); assert.equal(fake.state.lowcutHz, 75);
    assert.equal(fake.state.rfPowerMw, 50);
    await d.setSleep(2); assert.equal(d.live.wts1.get(0).sleep, 2);
    await d.setSleep(0); assert.equal(d.live.wts1.get(0).sleep, 0);
    await d.setName('Lav 2'); assert.equal(fake.state.name, 'Lav 2');
    assert.equal(d.live.general2.name, 'Lav 2');
  });
});

describe('receiver', () => {
  let fake, d;
  before(async () => {
    ({ fake, driver: d } = await unit({ kind: 'receiver', channels: 4 }));
    await d.connect(); await d.readConfig(); await d.readLevels(); await d.readChannels();
  });
  after(async () => { d.close(); await fake.close(); });

  test('every channel has its own blocks', () => {
    assert.equal(d.config.wts3.size, 4);
    assert.equal(d.live.wts1.size, 4);
    assert.equal(d.live.wts3.size, 4);
    assert.equal(d.live.wts1.get(3).frequencyCode, 5824);
  });

  test('a channel is addressed by the index inside the block', async () => {
    await d.setFrequency(2, 577.7);
    assert.deepEqual(fake.state.channels.map((c) => c.frequencyCode), [5800, 5808, 5777, 5824]);
    await d.setGain(1, -5);
    assert.deepEqual(fake.state.channels.map((c) => c.gain), [0, -5, 0, 0]);
    await d.setChannelOn(3, false);
    assert.deepEqual(fake.state.channels.map((c) => c.channelOn), [true, true, true, false]);
    assert.equal(d.live.wts3.get(3).channelOn, false);
    await d.setOutputMode(0, 2);
    assert.equal(fake.state.channels[0].outputMode, 2);
    assert.equal(fake.state.channels[0].channelOn, true);
  });
});

describe('networks', () => {
  test('a unit already in this network is only identified', async () => {
    const mac = Buffer.from('a4c138aabbcc', 'hex');
    const { fake, driver } = await unit({ mac, network: networkFor(mac), nodeId: 1 });
    await driver.connect();
    assert.deepEqual(fake.frames.map((f) => f[0]), [P.Type.IDENTIFY]);
    driver.close(); await fake.close();
  });

  test('a unit in another network is refused', async () => {
    const { fake, driver } = await unit({ network: Buffer.from('515253', 'hex'), nodeId: 4 });
    await assert.rejects(() => driver.connect(), /another network/);
    assert.ok(!fake.frames.some((f) => f[0] === P.Type.JOIN));
    driver.close(); await fake.close();
  });

  test('a silent unit fails with a message', async () => {
    const { fake, driver } = await unit({ answers: false });
    await assert.rejects(() => driver.connect());
    driver.close(); await fake.close();
  });
});
