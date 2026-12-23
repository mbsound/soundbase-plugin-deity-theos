// Writes the manifest's products and state keys from driver/models.js and driver/layouts.js, so the
// catalog and the manifest cannot drift apart.
//   npm run build:manifest

import { readFileSync, writeFileSync } from 'node:fs';
import { PRODUCTS, key } from '../driver/models.js';
import { layoutFor, CHANNEL_KEYS, DEVICE_KEYS } from '../driver/layouts.js';

const path = new URL('../soundbase-plugin.json', import.meta.url);
const m = JSON.parse(readFileSync(path, 'utf8'));

m.products = PRODUCTS.map((p) => ({
  deviceTypeId: p.deviceTypeId,
  manufacturer: p.manufacturer,
  model: p.model,
  family: p.family,
  capabilities: p.capabilities,
  traits: p.traits,
  ...(p.channelName ? { channelName: p.channelName } : {}),
  layout: layoutFor(p),
}));

m.stateKeys = [
  'connection', 'deviceName', 'channelName', 'frequency', 'mute', 'battery',
  ...DEVICE_KEYS.map((k) => ({ key: key(k), scope: 'device', op: 'replace' })),
  ...CHANNEL_KEYS.map((k) => ({ key: key(k), scope: 'channel', op: 'merge' })),
];

writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
console.log(`[build-manifest] ${m.products.length} products, ${m.stateKeys.length} state keys`);
