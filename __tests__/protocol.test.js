// Frame and block encodings.
//   node --test __tests__/protocol.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../driver/protocol.js';

const hex = (b) => Buffer.from(b).toString('hex');
const NET = Buffer.from('123456', 'hex');

test('identify frame for a unit in no network', () => {
  assert.equal(hex(P.identifyFrame(P.NO_NETWORK)), 'a006ffffffa3');
});

test('join frame for one node', () => {
  assert.equal(hex(P.joinFrame(NET, [{ mac3: Buffer.from('ddeeff', 'hex'), nodeId: 1 }])), 'a10a123456ddeeff0112');
});

test('general configuration read for node 1', () => {
  const frame = P.dataFrame(NET, [1], P.configReadLoad(P.ConfigBlock.GENERAL));
  assert.equal(hex(frame), `a31b12345600000104ff${'00'.repeat(15)}0361`);
});

test('live read asks for every field', () => {
  const load = P.liveReadLoad(P.LiveBlock.WTS, 0);
  assert.equal(load.length, 18);
  assert.equal(load[0], (13 << 3) | 4);
  assert.deepEqual([...load.subarray(1, 4)], [0xff, 0xff, 0x00]);
  assert.equal(load[17], P.sum8(load.subarray(0, 17)));
});

test('node mask is big-endian, node n at bit n-1', () => {
  const frame = P.dataFrame(NET, [1, 9, 24], Buffer.alloc(18));
  assert.deepEqual([...frame.subarray(5, 8)], [0x80, 0x01, 0x01]);
});

test('a new level block carries the defaults', () => {
  const b = P.packWtsLive1(P.newWtsLive1({ frequencyCode: 5812, channelIndex: 2 }));
  assert.equal(b[0], 1);
  assert.equal(b.readUInt16LE(3), 5812 | (1 << 14));
  assert.equal(b[6], 2 << 4);
  assert.equal(b[10], 0x28);
  assert.equal(b[12], 0xd0);
  assert.equal(b[13], 0x0f);
  const back = P.unpackWtsLive1(b);
  assert.equal(back.frequencyCode, 5812);
  assert.equal(back.channelIndex, 2);
  assert.equal(back.area, 253);
  assert.equal(back.rssi, 4);
});

test('gain is sign and magnitude', () => {
  assert.equal(P.packWtsLive1(P.newWtsLive1({ gain: -6 }))[9], 0x86);
  assert.equal(P.unpackWtsLive1(P.packWtsLive1(P.newWtsLive1({ gain: -6 }))).gain, -6);
  assert.equal(P.unpackWtsLive1(P.packWtsLive1(P.newWtsLive1({ gain: 20 }))).gain, 20);
});

test('switches sit above the channel index', () => {
  const b = P.packWtsLive1(P.newWtsLive1({ onOff: { mute: true } }));
  assert.equal(b[7], 1 << 4);
  assert.equal(P.unpackWtsLive1(b).onOff.mute, true);
  const off = P.switchWrite(b, 'mute', false);
  assert.equal(off[7], 0);
});

test('a switch write drops the remaining sleep time', () => {
  const b = P.packWtsLive1Full({ ...P.newWtsLive1({ sleep: 3 }), sleepMinutesLeft: 77 });
  assert.equal(P.unpackWtsLive1(b).sleepMinutesLeft, 77);
  const w = P.switchWrite(b, 'mute', true);
  assert.equal(P.unpackWtsLive1(w).sleepMinutesLeft, 0);
  assert.equal(P.unpackWtsLive1(w).sleep, 3);
  assert.equal(P.unpackWtsLive1(w).area, 253);
});

test('a new wireless block carries power and low cut as plain values', () => {
  const b = P.packWtsLive2({ rfPowerMw: 50, lowcutHz: 100 });
  assert.deepEqual([...b], [0, 0, 100, 0, 50, 2, 0, 0x40, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(P.unpackWtsLive2(b), { lowcutHz: 100, rfPowerMw: 50, packetIndex: 0 });
});

test('a channel block round-trips', () => {
  const b = P.packWtsLive3Full({ ...P.newWtsLive3({ frequencyCode: 5900, trx: P.Trx.RX, channelIndex: 3, outputMode: 2, channelOn: true, gain: -3 }), batteryLevel: 4, showBatteryTime: true, batteryHours: 6, batteryMinutes: 15 });
  const l = P.unpackWtsLive3(b);
  assert.equal(l.frequencyCode, 5900);
  assert.equal(l.channelIndex, 3);
  assert.equal(l.outputMode, 2);
  assert.equal(l.channelOn, true);
  assert.equal(l.gain, -3);
  assert.equal(l.batteryLevel, 4);
  assert.equal(l.batteryHours, 6);
  assert.equal(l.batteryMinutes, 15);
});

test('a name write pads to seven with spaces', () => {
  const b = P.packNameWrite('Boom');
  assert.equal(b.subarray(0, 7).toString('latin1'), 'Boom   ');
  assert.equal(b[9], 0x10);
  assert.equal(P.unpackGeneralLive2(b).name, 'Boom');
});

test('status block: battery time, level and charging', () => {
  const b = P.packGeneralLive2Full({ name: 'TX1', batteryHours: 5, batteryMinutes: 42, batteryLevel: 3, charging: true, showBatteryTime: true, batteryType: 2 });
  const g = P.unpackGeneralLive2(b);
  assert.deepEqual(g, { name: 'TX1', batteryHours: 5, batteryMinutes: 42, batteryLevel: 3, charging: true, showBatteryTime: true, batteryType: 2 });
});

test('frequency limits round-trip through the capability page', () => {
  const c = P.unpackWtsConfig2(P.packWtsConfig2({ frqStep: 1, frqMin: 5500, frqMax: 6080, lowcuts: [0, 75, 150], lowcutSettable: true, rfPowers: [10, 25, 30] }));
  assert.equal(c.frqMin, 5500);
  assert.equal(c.frqMax, 6080);
  assert.deepEqual(c.lowcuts, [0, 75, 150]);
  assert.deepEqual(c.rfPowers, [10, 25, 30]);
});

test('acknowledgement: configuration and live bodies are told apart', () => {
  const mac3 = Buffer.from('aabbcc', 'hex');
  const cfg = P.parseDataAck(P.dataAck(NET, 1, mac3, { kind: 'config', block: 4, area: 2, data: Buffer.alloc(18, 7) }));
  assert.equal(cfg.kind, 'config'); assert.equal(cfg.block, 4); assert.equal(cfg.area, 2); assert.equal(cfg.data.length, 18);
  const live = P.parseDataAck(P.dataAck(NET, 1, mac3, { kind: 'live', block: 13, area: 1, write: true, mask: 2049, data: Buffer.alloc(14, 9) }));
  assert.equal(live.kind, 'live'); assert.equal(live.write, true); assert.equal(live.mask, 2049); assert.equal(live.data.length, 14);
  assert.equal(live.nodeId, 1); assert.equal(hex(live.mac3), 'aabbcc');
});

test('identity advertisement', () => {
  const d = Buffer.alloc(29);
  d[0] = 0xf6; d[1] = 0x03; d[2] = 0xb0;
  Buffer.from('DE0100000004', 'hex').copy(d, 4);
  Buffer.from('a4c138001002', 'hex').copy(d, 10);
  Buffer.from('ffffff', 'hex').copy(d, 17);
  Buffer.from('RX A   ').copy(d, 20);
  const a = P.parseIdentityAdvert(d);
  assert.equal(a.productId, 'DE0100000004');
  assert.equal(hex(a.mac), 'a4c138001002');
  assert.equal(hex(a.network), 'ffffff');
  assert.equal(a.name, 'RX A');
  assert.equal(P.parseIdentityAdvert(d.subarray(0, 20)), null);
});
