// Deity Theos transmitters and receivers as SoundBase monitored devices.
//
//   discoverDevices          every Theos unit heard advertising over Bluetooth,
//                            and with "Simulated units" on, one simulated unit
//                            per product.
//   createMonitoringAdapter  open -> join, read capabilities and state, report;
//                            a timer keeps levels and settings current.
//                            setProperty -> one write, then the unit's answer
//                            is reported as state.
//
// Device logic lives in driver/. The driver talks to a simulated unit over TCP
// or to a real one through the Bluetooth hub; the code is the same either way.

import { HttpError } from '@soundbase/plugin-shell';
import { TheosDriver, openTcp, openBle } from './driver/driver.js';
import { BleHub } from './driver/ble-hub.js';
import * as P from './driver/protocol.js';
import { key, productByDeviceTypeId, productById, productByProductId } from './driver/models.js';

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
const bad = (message) => new HttpError(400, 'bad_request', message);
const BATTERY_BARS = 5;

// ---------------------------------------------------------------- simulators
let sims = null;
let simsStarting = null;

async function startSimulation() {
  if (sims) return sims;
  simsStarting ??= import('./driver/fake/simulate.js')
    .then((m) => m.startSimulators())
    .then((started) => { sims = started; return started; })
    .finally(() => { simsStarting = null; });
  return simsStarting;
}
async function stopSimulation() {
  const running = sims ?? (await simsStarting?.catch(() => null));
  sims = null;
  await running?.stop();
}

// ---------------------------------------------------------------- bluetooth
const log = (text) => console.error(`[deity-theos] ${text}`);
let hub = null;
let lastProblem = null;

function bluetooth() {
  hub ??= new BleHub({ log });
  return hub;
}
const bluetoothOn = (pluginConfig) => pluginConfig?.bluetooth !== false;

function heardUnits(pluginConfig) {
  if (!bluetoothOn(pluginConfig)) {
    if (hub?.running) hub.stop();
    return [];
  }
  const h = bluetooth();
  h.scan().then(() => { lastProblem = null; }, (err) => {
    if (err.message !== lastProblem) { lastProblem = err.message; log(err.message); }
  });
  return h.list().flatMap((u) => {
    const product = productByProductId(u.productId);
    if (!product) return [];
    return [{
      id: `ble:${u.mac.toString('hex')}`,
      name: u.name ? `${u.name} (${product.model.name})` : product.model.name,
      product: product.deviceTypeId,
      transport: { kind: 'bluetooth', address: u.macText },
    }];
  });
}

export async function discoverDevices(pluginConfig = {}) {
  if (pluginConfig.simulate === true) await startSimulation().catch(() => {});
  else if (sims || simsStarting) await stopSimulation();
  const simulated = (sims?.list() ?? []).map((u) => ({
    id: `sim:${u.key}`,
    name: `${u.name} (simulated)`,
    product: u.product,
    transport: { kind: 'simulated', address: u.mac },
  }));
  return [...heardUnits(pluginConfig), ...simulated];
}

// ---------------------------------------------------------------- text
const powerText = (mw) => (mw ? `${mw} mW` : 'Off');
const lowcutText = (hz) => (hz ? `${hz} Hz` : 'Off');
const sleepText = (minutes) => (minutes ? `${minutes} min` : 'Awake');
/** The gauge for a battery level; level 6 is USB-C power, level 7 (receiver channels) no pairing. */
function battery(level, hours, minutes, showTime, charging) {
  if (level === 6) return { usbPower: true, noPair: false };
  if (level === 7) return { usbPower: false, noPair: true };
  const gauge = { bars: Math.min(level, BATTERY_BARS), barCount: BATTERY_BARS, charging: !!charging };
  if (showTime) gauge.lifetimeInMinutes = hours * 60 + minutes;
  return { gauge, usbPower: false, noPair: false };
}

// ---------------------------------------------------------------- monitoring
class TheosMonitoringAdapter {
  constructor(device, pluginConfig) {
    this.device = device;
    this.pluginConfig = pluginConfig ?? {};
    this.refreshMs = Math.min(10000, Math.max(500, num(this.pluginConfig.refreshIntervalMs, 1000)));
    this.product = productByDeviceTypeId(device.product) ?? productById(String(device.id).replace(/^sim:/, ''));
    this.onState = null; this.onWarnings = null; this.onFatal = null;
    this.driver = null; this.timer = null; this.busy = false; this.tick = 0; this.closed = false;
  }

  get isReceiver() { return this.product?.kind === 'receiver'; }
  get channelCount() { return this.product?.channels ?? 1; }

  async #open() {
    const id = String(this.device.id ?? '');
    if (/^sim:/.test(id)) {
      const unit = sims?.get(id.slice(4));
      if (!unit) throw new Error('this simulated unit is not running; turn on "Simulated units"');
      return { open: openTcp({ port: unit.port }), mac: P.parseMac(unit.mac) };
    }
    const mac = P.parseMac(/^ble:/.test(id) ? id.slice(4) : this.device.config?.address);
    if (!mac) throw bad('Enter the unit\'s address as twelve hexadecimal digits.');
    if (!bluetoothOn(this.pluginConfig)) throw new Error('Bluetooth is turned off in the plugin settings.');
    const h = bluetooth();
    const unit = await h.find(mac);
    const heard = productByProductId(unit.productId);
    if (heard) this.product = heard;
    return { open: openBle(h, unit), mac, heardNetwork: unit.network };
  }

  async open() {
    if (!this.product) throw bad(`unknown product ${this.device.product}`);
    const { open, mac, heardNetwork } = await this.#open();
    const d = new TheosDriver(open, { mac, heardNetwork, takeOver: this.pluginConfig.takeOver === true });
    this.driver = d;
    if (this.pluginConfig.diagnosticLogging === true) {
      const tag = mac.toString('hex');
      d.on('frame', (dir, data) => log(`${tag} ${dir} ${Buffer.from(data).toString('hex')}`));
    }
    try {
      await d.connect();
      await d.readConfig();
      await d.readGeneral();
      await d.readStatus();
      await d.readLevels();
      await d.readWireless();
      if (this.isReceiver) await d.readChannels();
    } catch (err) {
      d.close(); this.driver = null;
      throw err;
    }
    d.on('close', () => { if (!this.closed) this.onFatal?.(new Error('the connection to the unit was lost')); });
    this.onState?.('connection', { connected: true });
    this.onState?.(key('address'), mac.toString('hex').toUpperCase().replace(/(..)(?=.)/g, '$1:'));
    this.#publish();
    this.timer = setInterval(() => this.#poll(), this.refreshMs);
    return {
      channelCount: this.channelCount,
      properties: this.#properties(),
      propertyGroups: this.#groups(),
      identity: { model: this.product.model.name, firmware: d.live.general?.firmware },
    };
  }

  // ---------------------------------------------------------- reporting
  #publish() {
    const d = this.driver;
    if (!d) return;
    const g = d.live.general2;
    const first = d.live.wts1.get(0);
    const japan = first?.area === P.AREA_JAPAN;
    this.onWarnings?.(japan ? [{ id: 'frequency-plan', severity: 'info', message: 'This unit is set to a Japan frequency plan; its frequency is not shown or set here.' }] : []);
    if (d.live.general) this.onState?.(key('firmware'), d.live.general.firmware);

    const channels = (fn) => {
      const out = {};
      for (let i = 0; i < this.channelCount; i++) { const v = fn(i); if (v !== undefined) out[i + 1] = v; }
      return { channels: out };
    };
    const put = (k, fn) => { const v = channels(fn); if (Object.keys(v.channels).length) this.onState?.(k, v); };
    const level = (i) => d.live.wts1.get(i);

    if (!japan) put('frequency', (i) => (level(i) ? P.codeToMhz(level(i).frequencyCode) : undefined));
    put(key('rf'), (i) => level(i)?.rssi);
    put(key('af'), (i) => (level(i) ? Math.min(60, Math.max(level(i).peakLeft, level(i).peakRight)) : undefined));
    put(key('gain'), (i) => level(i)?.gain);
    put(key('gainText'), (i) => (level(i) ? `Gain ${level(i).gain}` : undefined));

    if (this.isReceiver) {
      const ch = (i) => d.live.wts3.get(i);
      this.onState?.('deviceName', g?.name || this.product.model.name);
      put('channelName', (i) => `CH ${i + 1}`);
      const b = (i) => (ch(i) ? battery(ch(i).batteryLevel, ch(i).batteryHours, ch(i).batteryMinutes, ch(i).showBatteryTime, ch(i).charging) : undefined);
      put('battery', (i) => b(i)?.gauge);
      put(key('usbPower'), (i) => b(i)?.usbPower);
      put(key('noPair'), (i) => b(i)?.noPair);
      put(key('channelOn'), (i) => ch(i)?.channelOn);
      put(key('channelOff'), (i) => (ch(i) ? !ch(i).channelOn : undefined));
      put(key('outputMode'), (i) => (ch(i) ? P.OUTPUT_MODES[ch(i).outputMode] : undefined));
      put(key('outputText'), (i) => (ch(i) ? P.OUTPUT_MODES[ch(i).outputMode] ?? '' : undefined));
      return;
    }

    this.onState?.('deviceName', this.product.model.displayName);
    put('channelName', () => (g ? g.name || this.product.model.name : undefined));
    put('mute', () => first?.onOff.mute);
    put(key('asleep'), () => (first ? first.sleep !== 0 : undefined));
    put(key('sleep'), () => (first ? sleepText(P.SLEEP_MINUTES[first.sleep]) : undefined));
    const w = d.live.wts2;
    put(key('rfPower'), () => (w ? powerText(w.rfPowerMw) : undefined));
    put(key('powerText'), () => (w ? powerText(w.rfPowerMw) : undefined));
    put(key('lowcut'), () => (w ? lowcutText(w.lowcutHz) : undefined));
    put(key('lowcutText'), () => (w ? `LC ${lowcutText(w.lowcutHz)}` : undefined));
    const b = g ? battery(g.batteryLevel, g.batteryHours, g.batteryMinutes, g.showBatteryTime, g.charging) : null;
    put('battery', () => b?.gauge);
    put(key('usbPower'), () => b?.usbPower);
    put(key('noPair'), () => b?.noPair);
  }

  async #poll() {
    if (this.busy || !this.driver) return;
    this.busy = true;
    try {
      const d = this.driver;
      this.tick = (this.tick + 1) % 5;
      await d.readLevels();
      if (this.tick === 1) await d.readStatus();
      else if (this.tick === 2) await d.readWireless();
      else if (this.tick === 3 && this.isReceiver) await d.readChannels();
      this.#publish();
    } catch (err) {
      if (!this.closed) this.onFatal?.(err);
    } finally { this.busy = false; }
  }

  // ---------------------------------------------------------- settings
  #properties() {
    const d = this.driver;
    const ch = (id, label, group, binding, value, more = {}) => ({
      id, label, group, scope: 'channel', access: 'readWrite', stateBinding: { key: binding }, value, ...more,
    });
    const choices = (list) => ({ type: 'enum', options: list });
    const range = d.frequencyRange;
    const frequency = { type: 'number', step: 0.1, unit: 'MHz', ...(range ?? {}) };
    const gainOf = (i) => {
      const c = d.config.wts3.get(i);
      return c && c.gainMax > c.gainMin
        ? { type: 'number', min: c.gainMin, max: c.gainMax, step: c.gainStep || 1 }
        : { type: 'number', step: 1 };
    };
    const japan = d.live.wts1.get(0)?.area === P.AREA_JAPAN;
    const list = [];
    const about = [
      { id: 'firmware', label: 'Firmware', group: 'about', scope: 'device', access: 'readOnly', stateBinding: { key: key('firmware') }, value: { type: 'string' } },
      { id: 'address', label: 'Bluetooth address', group: 'about', scope: 'device', access: 'readOnly', stateBinding: { key: key('address') }, value: { type: 'string' } },
    ];

    if (this.isReceiver) {
      if (d.config.general?.nameSupport !== false) {
        list.push({ id: 'deviceName', label: 'Name', group: 'unit', scope: 'device', access: 'readWrite', stateBinding: { key: 'deviceName' }, value: { type: 'string', maxLength: P.NAME_LENGTH } });
      }
      if (!japan) list.push(ch('frequency', 'Frequency', 'channel', 'frequency', frequency));
      for (let i = 0; i < this.channelCount; i++) {
        const c = d.config.wts3.get(i);
        const own = { channelIndex: i + 1 };
        if (!c || c.channelSwitchSupport) list.push(ch('channelOn', 'Channel', 'channel', key('channelOn'), { type: 'boolean', labels: { true: 'On', false: 'Off' } }, own));
        if (c?.outputModes.length) list.push(ch('outputMode', 'Output', 'channel', key('outputMode'), choices(c.outputModes), own));
        if (!c || c.gainSupport) list.push(ch('gain', 'Output gain', 'channel', key('gain'), gainOf(i), own));
      }
      return [...list, ...about];
    }

    if (d.config.general?.nameSupport !== false) list.push(ch('channelName', 'Name', 'channel', 'channelName', { type: 'string', maxLength: P.NAME_LENGTH }));
    list.push(ch('mute', 'Mute', 'channel', 'mute', { type: 'boolean', labels: { true: 'Muted', false: 'Live' } }));
    if (!japan) list.push(ch('frequency', 'Frequency', 'rf', 'frequency', frequency));
    const w = d.config.wts2;
    if (w?.rfPowers.length) list.push(ch('rfPower', 'RF power', 'rf', key('rfPower'), choices(w.rfPowers.map(powerText))));
    if (d.config.wts3.get(0)?.gainSupport !== false) list.push(ch('gain', 'Gain', 'audio', key('gain'), gainOf(0)));
    if (w?.lowcutSettable && w.lowcuts.length) list.push(ch('lowcut', 'Low cut', 'audio', key('lowcut'), choices(w.lowcuts.map(lowcutText))));
    list.push(ch('sleep', 'Sleep', 'power', key('sleep'), choices(P.SLEEP_MINUTES.map(sleepText))));
    return [...list, ...about];
  }

  #groups() {
    const about = { id: 'about', label: 'About', collapsed: true };
    if (this.isReceiver) return [{ id: 'unit', label: 'Receiver' }, { id: 'channel', label: 'Channel' }, about];
    return [{ id: 'channel', label: 'Transmitter' }, { id: 'rf', label: 'RF' }, { id: 'audio', label: 'Audio' }, { id: 'power', label: 'Power' }, about];
  }

  async setProperty({ propertyId, channelIndex, value }) {
    const d = this.driver;
    if (!d) throw new HttpError(503, 'device_unavailable', 'the unit is not open');
    const index = (channelIndex ?? 1) - 1;
    if (index < 0 || index >= this.channelCount) throw bad(`no channel ${channelIndex}`);
    const number = () => {
      const v = Number(value);
      if (value === '' || value === null || !Number.isFinite(v)) throw bad(`${propertyId} takes a number`);
      return v;
    };
    const pick = (texts, values) => {
      const i = texts.indexOf(String(value));
      if (i < 0) throw bad(`${propertyId} does not take "${value}"`);
      return values[i];
    };
    const rx = this.isReceiver;
    try {
      if (propertyId === 'frequency') await d.setFrequency(index, number());
      else if (propertyId === 'gain') await d.setGain(index, number());
      else if (propertyId === 'deviceName' && rx) await d.setName(String(value ?? ''));
      else if (propertyId === 'channelOn' && rx) await d.setChannelOn(index, value === true);
      else if (propertyId === 'outputMode' && rx) await d.setOutputMode(index, pick(P.OUTPUT_MODES, P.OUTPUT_MODES.map((_, i) => i)));
      else if (propertyId === 'channelName' && !rx) await d.setName(String(value ?? ''));
      else if (propertyId === 'mute' && !rx) await d.setMute(value === true);
      else if (propertyId === 'rfPower' && !rx) await d.setRfPower(pick(P.RF_POWERS_MW.map(powerText), P.RF_POWERS_MW));
      else if (propertyId === 'lowcut' && !rx) await d.setLowcut(pick(P.LOWCUTS_HZ.map(lowcutText), P.LOWCUTS_HZ));
      else if (propertyId === 'sleep' && !rx) await d.setSleep(pick(P.SLEEP_MINUTES.map(sleepText), P.SLEEP_MINUTES.map((_, i) => i)));
      else throw bad(`unknown property ${propertyId}`);
    } finally {
      this.#publish();
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer); this.timer = null;
    try { this.driver?.close(); } catch {}
    this.driver = null;
  }
}

export function createMonitoringAdapter(device, pluginConfig) {
  return new TheosMonitoringAdapter(device, pluginConfig);
}
