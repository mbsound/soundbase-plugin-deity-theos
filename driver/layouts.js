// What a card shows. Levels are drawn on the units' own scales: RF as the four
// steps they report, audio as the 0 to 60 peak reading.

import { key } from './models.js';

const rf = { type: 'meter', bind: key('rf'), metric: 'RF_LEVEL', label: 'RF', scale: { min: 0, max: 4, steps: 4 } };
const af = { type: 'meter', bind: key('af'), metric: 'AUDIO_LEVEL', label: 'AF', scale: { min: 0, max: 60 } };
const value = (name, label, more = {}) => ({ type: 'value', bind: key(name), label, format: 'text', ...more });
const flag = (name, label, tone) => ({
  type: 'indicator', bind: key(name), label, tone, visibleWhen: { bind: key(name), equals: true },
});
const footer = [
  { type: 'battery', bind: 'battery', region: 'footer' },
  { ...flag('usbPower', 'USB-C', 'info'), region: 'footer' },
  { ...flag('noPair', 'No Pair', 'warning'), region: 'footer' },
];
const device = [
  { type: 'indicator', bind: 'connection.connected', label: 'Link', tone: 'success' },
  value('firmware', 'Firmware'),
];

export function layoutFor(product) {
  if (product.kind === 'transmitter') {
    return {
      meterStyle: 'bar',
      channel: [
        rf, af,
        { type: 'indicator', bind: 'mute', label: 'Mute' },
        flag('asleep', 'Sleep', 'info'),
        value('powerText', 'RF Power'),
        value('gainText', 'Gain'),
        value('lowcutText', 'Low Cut'),
        ...footer,
      ],
      device,
    };
  }
  return {
    meterStyle: 'bar',
    channel: [
      rf, af,
      flag('channelOff', 'Off', 'destructive'),
      value('outputText', 'Output'),
      value('gainText', 'Gain'),
      ...footer,
    ],
    device,
  };
}

export const CHANNEL_KEYS = [
  'rf', 'af', 'asleep', 'powerText', 'gainText', 'lowcutText', 'usbPower', 'noPair', 'channelOff', 'outputText',
  'gain', 'rfPower', 'lowcut', 'sleep', 'outputMode', 'channelOn',
];
export const DEVICE_KEYS = ['firmware', 'address'];
