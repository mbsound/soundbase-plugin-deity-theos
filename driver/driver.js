// One Deity Theos unit. Transport-agnostic: constructed with an `open()` that
// resolves to a link (subscribe / write / 'notify' / 'close'): BLE-RPC over TCP
// to a simulated unit, or the Bluetooth hub's link to a real one.
//
// Each unit is run as its own one-node network: the network id is taken from
// the unit's address, the node id is 1.

import net from 'node:net';
import { EventEmitter } from 'node:events';
import { BleRpcClient } from './ble-rpc.js';
import * as P from './protocol.js';

/** A link over TCP to a simulated unit. */
export function openTcp({ host = '127.0.0.1', port }) {
  return () => new Promise((resolve, reject) => {
    const s = net.createConnection({ host, port });
    s.once('connect', () => { s.setNoDelay(true); resolve(new BleRpcClient(s)); });
    s.once('error', reject);
  });
}

/** A link over Bluetooth to a unit the hub has heard. */
export function openBle(hub, unit) {
  return async () => hub.link(unit);
}

const NODE_ID = 1;
const OTHER_NETWORK = 'This unit belongs to another network. Remove it from that network in Sidus Audio, or turn on "Take over units from another network" in the plugin settings.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => Buffer.compare(a, b) === 0;

/** The network id a unit is given: the last three bytes of its address. */
export function networkFor(mac) {
  const id = P.mac3Of(mac);
  if (same(id, P.NO_NETWORK)) id[2] = 0xfe;
  return id;
}

export class TheosDriver extends EventEmitter {
  #open; #rpc = null; #waiters = new Set(); #chain = Promise.resolve(); #lastSent = 0;

  /**
   * @param {{mac: Buffer, heardNetwork?: Buffer, takeOver?: boolean, pacingMs?: number, timeoutMs?: number}} opts
   * heardNetwork: the network id the unit advertises, when known.
   * takeOver: remove the unit from another network before joining it to this one.
   */
  constructor(open, { mac, heardNetwork = null, takeOver = false, pacingMs = 200, timeoutMs = 2000 }) {
    super();
    this.#open = open;
    this.heardNetwork = heardNetwork;
    this.takeOver = takeOver;
    this.mac = mac;
    this.mac3 = P.mac3Of(mac);
    this.network = networkFor(mac);
    this.pacingMs = pacingMs;
    this.timeoutMs = timeoutMs;
    this.config = { general: null, wts2: null, wts3: new Map() };
    this.live = { general: null, general2: null, wts1: new Map(), wts1Raw: new Map(), wts2: null, wts3: new Map() };
  }

  async connect() {
    this.#rpc = await this.#open();
    this.#rpc.on('notify', (_char, data) => { this.emit('frame', 'rx', data); this.#onNotify(data); });
    this.#rpc.on('close', () => this.emit('close'));
    this.#rpc.on('error', () => {});
    await this.#rpc.subscribe('notify');
    await this.#enterNetwork();
    return this;
  }

  close() { this.#rpc?.close(); this.#rpc = null; }

  // ---------------------------------------------------------- frames
  #onNotify(data) {
    let msg = null;
    if (data[0] === P.Type.DATA_ACK) {
      const ack = P.parseDataAck(data);
      if (ack && same(ack.network, this.network) && ack.nodeId === NODE_ID && same(ack.mac3, this.mac3)) {
        if (!ack.write) this.#store(ack);
        msg = { type: 'data', ...ack };
      }
    } else if (data[0] === P.Type.IDENTIFY_ACK) msg = { type: 'identify', ...P.parseIdentifyAck(data) };
    else if (data[0] === P.Type.JOIN_ACK) msg = { type: 'join', ...P.parseJoinAck(data) };
    else if (data[0] === P.Type.DELETE_ACK) msg = { type: 'delete', ...P.parseDeleteAck(data) };
    if (!msg) return;
    for (const w of [...this.#waiters]) if (w.match(msg)) { this.#waiters.delete(w); w.resolve(msg); }
  }

  #store(ack) {
    const d = ack.data;
    if (ack.kind === 'config') {
      if (ack.block === P.ConfigBlock.GENERAL) this.config.general = P.unpackGeneralConfig(d);
      else if (ack.block === P.ConfigBlock.WTS && ack.area === 1) {
        const page = P.unpackWtsConfig2(d);
        if (page.page === 0) this.config.wts2 = page;
      } else if (ack.block === P.ConfigBlock.WTS && ack.area === 2) {
        const page = P.unpackWtsConfig3(d);
        this.config.wts3.set(page.channelIndex, page);
      }
    } else if (ack.block === P.LiveBlock.GENERAL) {
      if (ack.area === 0) this.live.general = P.unpackGeneralLive(d);
      else if (ack.area === 1) this.live.general2 = P.unpackGeneralLive2(d);
    } else if (ack.block === P.LiveBlock.WTS) {
      if (ack.area === 0) {
        const l = P.unpackWtsLive1(d);
        this.live.wts1.set(l.channelIndex, l);
        this.live.wts1Raw.set(l.channelIndex, d);
      } else if (ack.area === 1) {
        const l = P.unpackWtsLive2(d);
        if (l.packetIndex !== 1) this.live.wts2 = l;
      } else if (ack.area === 2) {
        const l = P.unpackWtsLive3(d);
        if (!l.extended && !l.ifb) this.live.wts3.set(l.channelIndex, l);
      }
    }
    this.emit('change', ack);
  }

  /** Frames leave one at a time, spaced apart. */
  #send(frame) {
    const run = async () => {
      const wait = this.#lastSent + this.pacingMs - Date.now();
      if (wait > 0) await sleep(wait);
      if (!this.#rpc) throw new Error('not connected');
      this.emit('frame', 'tx', frame);
      await this.#rpc.write('write', frame, false);
      this.#lastSent = Date.now();
    };
    this.#chain = this.#chain.then(run, run);
    return this.#chain;
  }

  #wait(match, timeoutMs = this.timeoutMs) {
    let waiter;
    const promise = new Promise((resolve) => {
      const timer = setTimeout(() => { this.#waiters.delete(waiter); resolve(null); }, timeoutMs);
      waiter = { match, resolve: (m) => { clearTimeout(timer); resolve(m); } };
      this.#waiters.add(waiter);
    });
    return promise;
  }

  /** Send and wait for the matching answer; sent once more if none comes. */
  async #ask(frame, match, what) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const answer = this.#wait(match, this.timeoutMs + this.pacingMs);
      await this.#send(frame);
      const got = await answer;
      if (got) return got;
    }
    throw new Error(`the unit did not answer (${what})`);
  }

  // ---------------------------------------------------------- network
  async #identify(network) {
    const ack = await this.#ask(P.identifyFrame(network), (m) => m.type === 'identify', 'identify').catch(() => null);
    return !!ack?.ok && same(ack.network, network);
  }

  async #enterNetwork() {
    const heard = this.heardNetwork;
    const foreign = heard && !same(heard, this.network) && !same(heard, P.NO_NETWORK);
    if (foreign) {
      if (!this.takeOver) throw new Error(OTHER_NETWORK);
      await this.#leave(heard);
    } else if (!heard || same(heard, this.network)) {
      if (await this.#identify(this.network)) return;
    }
    if (!(await this.#identify(P.NO_NETWORK))) throw new Error(OTHER_NETWORK);
    const frame = P.joinFrame(this.network, [{ mac3: this.mac3, nodeId: NODE_ID }]);
    await this.#ask(frame, (m) => m.type === 'join' && same(m.mac3, this.mac3) && same(m.network, this.network), 'join');
  }

  /** Remove the unit from the network it advertises, the way a controller of that network would. */
  async #leave(network) {
    if (!(await this.#identify(network))) throw new Error('the unit did not accept its own network id; it could not be removed from that network');
    const ack = await this.#ask(P.deleteFrame(network, this.mac3), (m) => m.type === 'delete' && same(m.mac3, this.mac3), 'remove from network');
    if (!ack.ok) throw new Error('the unit refused to leave its network');
    await sleep(Math.max(this.pacingMs, 50));
  }

  #data(loadBytes) { return P.dataFrame(this.network, [NODE_ID], loadBytes); }

  // ---------------------------------------------------------- reading
  /** The unit's capability pages. Resolves once they stop arriving. */
  async readConfig() {
    const frame = this.#data(P.configReadLoad(P.ConfigBlock.GENERAL));
    for (let attempt = 0; attempt < 3 && !this.config.general; attempt++) {
      let last = Date.now();
      const onChange = () => { last = Date.now(); };
      this.on('change', onChange);
      await this.#send(frame);
      const until = Date.now() + this.timeoutMs;
      while (Date.now() < until && !(this.config.general && Date.now() - last > 300)) await sleep(50);
      this.off('change', onChange);
    }
    if (!this.config.general) throw new Error('the unit did not answer (configuration)');
    return this.config;
  }

  #read(block, area, what) {
    return this.#ask(this.#data(P.liveReadLoad(block, area)),
      (m) => m.type === 'data' && m.kind === 'live' && !m.write && m.block === block && m.area === area, what);
  }
  readLevels() { return this.#read(P.LiveBlock.WTS, 0, 'levels'); }
  readWireless() { return this.#read(P.LiveBlock.WTS, 1, 'wireless settings'); }
  readChannels() { return this.#read(P.LiveBlock.WTS, 2, 'channels'); }
  readGeneral() { return this.#read(P.LiveBlock.GENERAL, 0, 'versions'); }
  readStatus() { return this.#read(P.LiveBlock.GENERAL, 1, 'name and battery'); }

  // ---------------------------------------------------------- writing
  #write(block, area, mask, block14, what) {
    return this.#ask(this.#data(P.liveWriteLoad(block, area, mask, block14)),
      (m) => m.type === 'data' && m.kind === 'live' && m.write && m.block === block && m.area === area, what);
  }
  #wts1(mask, fields, what) {
    return this.#write(P.LiveBlock.WTS, 0, mask, P.packWtsLive1(P.newWtsLive1(fields)), what);
  }

  /** Limits the unit reported, as megahertz; null when it reported none. */
  get frequencyRange() {
    const c = this.config.wts2;
    if (!c || !(c.frqMax > c.frqMin)) return null;
    return { min: P.codeToMhz(c.frqMin), max: P.codeToMhz(c.frqMax) };
  }

  async setFrequency(channelIndex, mhz) {
    let v = Number(mhz);
    const r = this.frequencyRange;
    if (r) v = Math.min(r.max, Math.max(r.min, v));
    await this.#wts1(P.Wts1Field.WIRELESS | P.Wts1Field.CHANNEL_INDEX,
      { channelIndex, frequencyCode: P.mhzToCode(v) }, 'frequency');
    await this.readLevels();
  }

  async setGain(channelIndex, gain) {
    const c = this.config.wts3.get(channelIndex);
    let v = Math.round(Number(gain));
    if (c && c.gainMax > c.gainMin) {
      const step = c.gainStep || 1;
      v = c.gainMin + Math.round((v - c.gainMin) / step) * step;
      v = Math.min(c.gainMax, Math.max(c.gainMin, v));
    }
    await this.#wts1(P.Wts1Field.GAIN, { channelIndex, gain: v }, 'gain');
    await this.readLevels();
  }

  async setMute(on) {
    const last = this.live.wts1Raw.get(0) ?? (await this.readLevels(), this.live.wts1Raw.get(0));
    if (!last) throw new Error('the unit has not reported its switches');
    await this.#write(P.LiveBlock.WTS, 0, P.Wts1Field.ON_OFF, P.switchWrite(last, 'mute', on), 'mute');
    await this.readLevels();
  }

  async setSleep(level) {
    await this.#wts1(P.Wts1Field.SLEEP, { sleep: level }, 'sleep');
    await this.readLevels();
  }

  async setLowcut(hz) {
    await this.#write(P.LiveBlock.WTS, 1, P.Wts2Field.LOWCUT | P.Wts2Field.PACKET_INDEX, P.packWtsLive2({ lowcutHz: hz }), 'low cut');
    await this.readWireless();
  }

  async setRfPower(mw) {
    await this.#write(P.LiveBlock.WTS, 1, P.Wts2Field.RF_POWER | P.Wts2Field.PACKET_INDEX, P.packWtsLive2({ rfPowerMw: mw }), 'RF power');
    await this.readWireless();
  }

  async setOutputMode(channelIndex, mode) {
    await this.#write(P.LiveBlock.WTS, 2, P.Wts3Field.OUTPUT_MODE,
      P.packWtsLive3(P.newWtsLive3({ channelIndex, outputMode: mode })), 'output');
    await this.readChannels();
  }

  async setChannelOn(channelIndex, on) {
    await this.#write(P.LiveBlock.WTS, 2, P.Wts3Field.CHANNEL_STATE,
      P.packWtsLive3(P.newWtsLive3({ channelIndex, trx: P.Trx.RX, channelOn: on })), 'channel switch');
    await this.readChannels();
  }

  async setName(name) {
    await this.#write(P.LiveBlock.GENERAL, 1, P.General2Field.NAME, P.packNameWrite(name), 'name');
    await this.readStatus();
  }
}
