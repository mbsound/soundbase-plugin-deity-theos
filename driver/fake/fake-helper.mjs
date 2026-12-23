// A stand-in for the Bluetooth bridge, for working with no radio: the same
// JSON lines on stdio, with simulated units behind it. Started in place of the
// bridge when SB_DEITY_THEOS_MOCK is set.
//
// SB_DEITY_THEOS_MOCK_UNITS (JSON) describes the units; by default one
// transmitter in no network and one two-channel receiver in a foreign network.

import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { createFakeTheos } from './fake-theos.js';

const DEFAULT = [
  { productId: 'DE0100000002', kind: 'transmitter', mac: 'a4c138000101', name: 'Boom' },
  { productId: 'DE0100000004', kind: 'receiver', channels: 2, mac: 'a4c138000102', name: 'Bag RX', network: '515253', nodeId: 3 },
];
const specs = process.env.SB_DEITY_THEOS_MOCK_UNITS ? JSON.parse(process.env.SB_DEITY_THEOS_MOCK_UNITS) : DEFAULT;

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const units = new Map();
for (const s of specs) {
  const fake = createFakeTheos({
    ...s, mac: Buffer.from(s.mac, 'hex'),
    network: s.network ? Buffer.from(s.network, 'hex') : undefined,
  });
  const id = randomUUID().toUpperCase();
  const unit = { id, fake, connected: false };
  fake.onNotify((data) => { if (unit.connected) out({ event: 'notify', peripheral: id, dataHex: data.toString('hex') }); });
  units.set(id, unit);
}

let scanning = false;
const advertise = () => {
  if (!scanning) return;
  for (const u of units.values()) out({ event: 'advert', peripheral: u.id, rssi: -50, mfgHex: u.fake.advert().toString('hex') });
};
setInterval(advertise, 200).unref();
out({ event: 'state', state: 'poweredOn' });

createInterface({ input: process.stdin }).on('line', (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  const unit = units.get(m.peripheral);
  if (m.op === 'state') return out({ id: m.id, ok: true, state: 'poweredOn' });
  if (m.op === 'scan') { scanning = m.on !== false; advertise(); return out({ id: m.id, ok: true }); }
  if (m.op === 'connect') {
    if (!unit) return out({ id: m.id, ok: false, error: 'the unit has not been seen' });
    unit.connected = true;
    return out({ id: m.id, ok: true, info: { services: ['FF01'], write: ['writeWithoutResponse'], notify: ['notify'], maxWrite: 182 } });
  }
  if (m.op === 'write') {
    if (!unit?.connected) return out({ id: m.id, ok: false, error: 'the unit is not connected' });
    out({ id: m.id, ok: true });
    return unit.fake.receive(Buffer.from(m.dataHex, 'hex'));
  }
  if (m.op === 'disconnect') { if (unit) unit.connected = false; return out({ id: m.id, ok: true }); }
  return out({ id: m.id, ok: false, error: `unknown op ${m.op}` });
}).on('close', () => process.exit(0));
