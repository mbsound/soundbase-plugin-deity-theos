// In-plugin simulated units, so every card and settings dialog can be looked
// at with no radio and no device (the plugin's "Simulated units" setting).
// One per product, listed by adapter.js as sim:<model> devices.

import { createFakeTheos } from './fake-theos.js';
import { PRODUCTS } from '../models.js';

export async function startSimulators() {
  const units = [];
  let n = 1;
  for (const p of PRODUCTS) {
    const mac = Buffer.from([0xa4, 0xc1, 0x38, 0x00, 0x10, n]);
    const fake = createFakeTheos({
      kind: p.kind, channels: p.channels, mac, name: p.model.name.slice(0, 7),
      frequencyCode: 5600 + n * 20, batteryLevel: p.model.id === 'dxtx' ? 6 : 1 + (n % 5), mute: n === 3,
    });
    const port = await fake.listen();
    units.push({ key: p.model.id, name: p.model.name, product: p.deviceTypeId, mac: mac.toString('hex'), port, fake });
    n++;
  }
  const byKey = new Map(units.map((u) => [u.key, u]));
  return {
    list: () => units,
    get: (k) => byKey.get(k) ?? null,
    async stop() { await Promise.all(units.map((u) => u.fake.close())); },
  };
}
