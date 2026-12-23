// A simulated Deity Theos unit, for working with no radio and no hardware. A
// TCP server speaking the BLE-RPC line protocol (../ble-rpc.js) as the BLE
// worker would, so the driver runs its whole path against it.

import net from 'node:net';
import * as P from '../protocol.js';
import { bufToHex, hexToBuf } from '../ble-rpc.js';

const same = (a, b) => Buffer.compare(a, b) === 0;

export function createFakeTheos(opts = {}) {
  const kind = opts.kind ?? 'transmitter';
  const channels = kind === 'receiver' ? (opts.channels ?? 2) : 1;
  const mac = opts.mac ?? Buffer.from('a4c138010203', 'hex');
  const mac3 = P.mac3Of(mac);

  const state = {
    network: opts.network ?? Buffer.from(P.NO_NETWORK),
    nodeId: opts.nodeId ?? 0,
    name: opts.name ?? 'Theos',
    hardware: '1.0', firmware: opts.firmware ?? '1.2',
    batteryLevel: opts.batteryLevel ?? 4, batteryHours: 5, batteryMinutes: 30, charging: false,
    showBatteryTime: true, batteryType: 0,
    lowcutHz: 0, rfPowerMw: opts.rfPowerMw ?? 25,
    frqMin: 5500, frqMax: 6080, frqStep: 1,
    answers: opts.answers ?? true,
    channels: Array.from({ length: channels }, (_, i) => ({
      frequencyCode: (opts.frequencyCode ?? 5800) + i * 8,
      peakLeft: 30 + i * 4, peakRight: 28 + i * 4, rssi: Math.max(1, 4 - i),
      onOff: { nativeMonitor: false, remoteMonitor: false, denoise: false, mute: !!opts.mute, lowcut: false, sc: false, limiter: false },
      gain: kind === 'transmitter' ? 12 : 0,
      sleep: 0, sleepMinutesLeft: 0,
      outputMode: 0, channelOn: true, batteryLevel: i === 3 ? 7 : 3 + (i % 3), txBatteryHours: 4, txBatteryMinutes: 10 + i,
    })),
  };
  const trx = kind === 'receiver' ? P.Trx.RX : P.Trx.TX;
  const log = [];
  const sockets = new Set();
  const listeners = new Set();

  const notify = (data) => {
    for (const fn of listeners) fn(data);
    const line = JSON.stringify({ event: 'notify', char: 'notify', dataHex: bufToHex(data) }) + '\n';
    for (const s of sockets) if (s.subscribed) s.write(line);
  };
  const ack = (a) => notify(P.dataAck(state.network, state.nodeId, mac3, a));

  // ------------------------------------------------------------ blocks
  const wts1 = (i) => {
    const c = state.channels[i];
    return P.packWtsLive1Full({
      timesync: 0, frequencyCode: c.frequencyCode, trx, peakLeft: c.peakLeft, peakRight: c.peakRight,
      channelIndex: i, onOff: c.onOff, color: 0, gain: c.gain, rfMute: false, rssi: c.rssi, soundChannel: 0,
      sleep: c.sleep, sleepMinutesLeft: c.sleepMinutesLeft, area: 253, subArea: 0,
    });
  };
  const wts2 = () => P.packWtsLive2({ lowcutHz: state.lowcutHz, rfPowerMw: state.rfPowerMw });
  const wts3 = (i) => {
    const c = state.channels[i];
    return P.packWtsLive3Full({
      frequencyCode: c.frequencyCode, trx, gain: c.gain, batteryHours: c.txBatteryHours, batteryMinutes: c.txBatteryMinutes,
      charging: false, channelIndex: i, outputMode: c.outputMode, channelOn: c.channelOn,
      batteryLevel: c.batteryLevel, showBatteryTime: true,
    });
  };
  const general = () => P.packGeneralLive({ hardware: state.hardware, firmware: state.firmware });
  const general2 = () => P.packGeneralLive2Full(state);

  function readConfig() {
    ack({ kind: 'config', block: P.ConfigBlock.GENERAL, area: 0, data: P.packGeneralConfig({ nameSupport: true, batterySupport: true, batteryTypes: [true, true, true, true] }) });
    ack({ kind: 'config', block: P.ConfigBlock.WTS, area: 1, data: P.packWtsConfig2({
      frqStep: state.frqStep, frqMin: state.frqMin, frqMax: state.frqMax,
      lowcuts: [0, 75, 100, 150], lowcutSettable: true, rfPowers: [10, 25, 50],
    }) });
    state.channels.forEach((_, i) => ack({ kind: 'config', block: P.ConfigBlock.WTS, area: 2, data: P.packWtsConfig3({
      channelCount: channels, channelIndex: i, trx,
      outputModes: kind === 'receiver' ? ['RX1', 'RX2', 'RX1+RX2'] : [],
      gainMin: kind === 'receiver' ? -20 : 0, gainMax: kind === 'receiver' ? 10 : 30, gainStep: kind === 'receiver' ? 1 : 3,
      gainSupport: true, channelSwitchSupport: kind === 'receiver',
    }) }));
  }

  function readLive(block, area) {
    const live = (data) => ack({ kind: 'live', block, area, data });
    if (block === P.LiveBlock.GENERAL && area === 0) return live(general());
    if (block === P.LiveBlock.GENERAL && area === 1) return live(general2());
    if (block !== P.LiveBlock.WTS) return undefined;
    if (area === 0) return state.channels.forEach((_, i) => live(wts1(i)));
    if (area === 1) return live(wts2());
    if (area === 2 && kind === 'receiver') return state.channels.forEach((_, i) => live(wts3(i)));
    return undefined;
  }

  function writeLive(block, area, mask, data) {
    if (block === P.LiveBlock.GENERAL && area === 1) {
      if (mask & P.General2Field.NAME) state.name = data.subarray(0, P.NAME_LENGTH).toString('latin1').trimEnd();
    } else if (block === P.LiveBlock.WTS && area === 0) {
      const l = P.unpackWtsLive1(data);
      const c = state.channels[l.channelIndex];
      if (!c) return;
      if (mask & P.Wts1Field.WIRELESS) c.frequencyCode = l.frequencyCode;
      if (mask & P.Wts1Field.GAIN) c.gain = l.gain;
      if (mask & P.Wts1Field.ON_OFF) c.onOff = l.onOff;
      if (mask & P.Wts1Field.SLEEP) { c.sleep = l.sleep; c.sleepMinutesLeft = P.SLEEP_MINUTES[l.sleep] ?? 0; }
    } else if (block === P.LiveBlock.WTS && area === 1) {
      const l = P.unpackWtsLive2(data);
      if (mask & P.Wts2Field.LOWCUT) state.lowcutHz = l.lowcutHz;
      if (mask & P.Wts2Field.RF_POWER) state.rfPowerMw = l.rfPowerMw;
    } else if (block === P.LiveBlock.WTS && area === 2) {
      const l = P.unpackWtsLive3(data);
      const c = state.channels[l.channelIndex];
      if (!c) return;
      if (mask & P.Wts3Field.OUTPUT_MODE) c.outputMode = l.outputMode;
      if (mask & P.Wts3Field.CHANNEL_STATE) c.channelOn = l.channelOn;
    }
    ack({ kind: 'live', block, area, write: true, mask, data });
  }

  // ------------------------------------------------------------ frames
  function onFrame(f) {
    log.push(f);
    if (!state.answers) return;
    if (f[f.length - 1] !== P.sum8(f.subarray(0, f.length - 1))) return;
    const frameNet = f.subarray(2, 5);
    if (f[0] === P.Type.IDENTIFY) {
      notify(Buffer.from([P.Type.IDENTIFY_ACK, 0x07, ...frameNet, same(frameNet, state.network) ? 1 : 0, 0]));
    } else if (f[0] === P.Type.JOIN) {
      for (let o = 5; o + 4 <= f.length - 1; o += 4) {
        if (!same(f.subarray(o, o + 3), mac3)) continue;
        state.network = Buffer.from(frameNet); state.nodeId = f[o + 3];
        notify(Buffer.from([P.Type.JOIN_ACK, 0x0b, ...state.network, state.nodeId, ...mac3, 1, 0]));
      }
    } else if (f[0] === P.Type.DELETE) {
      if (!same(frameNet, state.network) || !same(f.subarray(5, 8), mac3)) return;
      notify(Buffer.from([P.Type.DELETE_ACK, 0x0a, ...state.network, ...mac3, 1, 0]));
      state.network = Buffer.from(P.NO_NETWORK); state.nodeId = 0;
    } else if (f[0] === P.Type.DATA) {
      if (!same(frameNet, state.network) || state.nodeId < 1) return;
      const mask = (f[5] << 16) | (f[6] << 8) | f[7];
      if (!((mask >> (state.nodeId - 1)) & 1)) return;
      const load = f.subarray(8, 26);
      if (load[17] !== P.sum8(load.subarray(0, 17))) return;
      const write = (load[0] & 0x80) !== 0, block = (load[0] >> 3) & 15, area = load[0] & 3;
      if (block <= 6) { if (!write && block === P.ConfigBlock.GENERAL) readConfig(); return; }
      if (write) writeLive(block, area, (load[1] << 8) | load[2], Buffer.from(load.subarray(3, 17)));
      else readLive(block, area);
    }
  }

  const server = net.createServer((sock) => {
    sockets.add(sock);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.op === 'subscribe') sock.subscribed = true;
        sock.write(JSON.stringify({ id: msg.id, ok: true }) + '\n');
        if (msg.op === 'write') onFrame(hexToBuf(msg.dataHex));
      }
    });
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
  });

  return {
    server, kind, mac,
    get frames() { return log; },
    get state() { return state; },
    /** Without TCP: hand the unit a frame, and hear what it notifies. */
    receive: onFrame,
    onNotify(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    advert: () => P.identityAdvert({ productId: opts.productId ?? 'DE0100000002', mac, network: state.network, name: state.name }),
    listen() { return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))); },
    close() {
      for (const s of sockets) s.destroy();
      return new Promise((r) => server.close(() => r()));
    },
  };
}
