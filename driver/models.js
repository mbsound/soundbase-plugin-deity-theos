// The products this plugin provides. soundbase-plugin.json is generated from
// this list and driver/layouts.js (npm run build-manifest); a test checks they agree.

export const PLUGIN_ID = 'deity-theos';
export const key = (name) => `x.${PLUGIN_ID}.${name}`;

export const MANUFACTURER = {
  id: 'deity', name: 'Deity',
  logo: { light: 'logos/deity-light.png', dark: 'logos/deity-dark.png' },
};
export const TX_FAMILY = { id: 'deity-theos-tx', name: 'Deity Theos transmitters' };
export const RX_FAMILY = { id: 'deity-theos-rx', name: 'Deity Theos receivers' };

const tx = (id, name, productId) => ({
  deviceTypeId: `plugin:${PLUGIN_ID}/${id}`, productId, kind: 'transmitter', channels: 1,
  manufacturer: MANUFACTURER, family: TX_FAMILY,
  model: { id, name, displayName: name },
  capabilities: { deviceProperties: true, name: true, frequency: true, mute: true, battery: true },
  traits: { isTransmitter: true, isPortable: true, channelCount: 1 },
  channelName: { maxLength: 7, allowsSpaces: true, allowedChars: '^[\\x20-\\x7E]*$' },
});
const rx = (id, name, productId, channels) => ({
  deviceTypeId: `plugin:${PLUGIN_ID}/${id}`, productId, kind: 'receiver', channels,
  manufacturer: MANUFACTURER, family: RX_FAMILY,
  model: { id, name, displayName: name },
  capabilities: { deviceProperties: true, frequency: true, battery: true },
  traits: { isReceiver: true, isPortable: true, channelCount: channels },
});

export const PRODUCTS = [
  tx('dbtx', 'DBTX', 'DE0100000002'),
  tx('dbtx-plus', 'DBTX+', 'DE010000000E'),
  tx('dltx', 'DLTX', 'DE0100000006'),
  tx('dxtx', 'DXTX', 'DE0100000007'),
  rx('drx', 'DRX', 'DE0100000009', 1),
  rx('d2rx', 'D2RX', 'DE0100000004', 2),
  rx('d4rx', 'D4RX', 'DE010000000D', 4),
];

export const productById = (id) => PRODUCTS.find((p) => p.model.id === id) ?? null;
export const productByDeviceTypeId = (id) => PRODUCTS.find((p) => p.deviceTypeId === id) ?? null;
export const productByProductId = (id) => PRODUCTS.find((p) => p.productId === String(id).toUpperCase()) ?? null;
