// Deity Theos wire format. Pure encode/decode, no I/O.
//
// A device is addressed by a 3-byte network id and a 1-byte node id. Frames
// are written to the write characteristic and answered as notifications.
// Every frame ends in an 8-bit sum of the bytes before it.

export const UUID = {
  service: '0000ff01-0000-1000-8000-00805f9b34fb',
  write: '0000ff02-0000-1000-8000-00805f9b34fb',
  notify: '0000ff03-0000-1000-8000-00805f9b34fb',
};
export const CHAR = { write: UUID.write, notify: UUID.notify };

export const Type = {
  IDENTIFY: 0xa0, JOIN: 0xa1, DELETE: 0xa2, DATA: 0xa3,
  JOIN_ACK: 0xa6, DELETE_ACK: 0xa7, DATA_ACK: 0xb5, IDENTIFY_ACK: 0xb8,
  ADVERT_IDENTITY: 0xb0,
};
export const NO_NETWORK = Buffer.from([0xff, 0xff, 0xff]);

export const ConfigBlock = { GENERAL: 0, MIC: 1, REC_TC: 2, MIX: 3, WTS: 4 };
export const LiveBlock = { GENERAL: 7, MIC: 8, REC: 9, TC: 10, MIX: 11, FILE: 12, WTS: 13, ALL: 15 };
export const Trx = { RX: 0, TX: 1, IFB: 2, TRX: 3 };

// target-field masks
export const General2Field = { NAME: 32768 };
export const Wts1Field = { WIRELESS: 8192, CHANNEL_INDEX: 512, ON_OFF: 256, GAIN: 32, SLEEP: 8 };
export const Wts2Field = { LOWCUT: 8192, RF_POWER: 2048, PACKET_INDEX: 1 };
export const Wts3Field = { OUTPUT_MODE: 256, CHANNEL_STATE: 64 };

export const RF_POWERS_MW = [0, 10, 20, 25, 50, 100, 30];   // by support-bit number
export const LOWCUTS_HZ = [0, 75, 100, 150];                // by support-bit number
export const OUTPUT_MODES = ['RX1', 'RX2', 'RX1+RX2', 'RX1+RX2 MIX', 'MONITOR'];
export const SLEEP_MINUTES = [0, 30, 60, 90, 120, 150, 180, 210, 240];
export const BATTERY_TYPES = ['Deity', 'Alkaline', 'Lithium', 'NiMH'];
export const NAME_LENGTH = 7;
export const AREA_JAPAN = 42;

export const sum8 = (bytes) => bytes.reduce((a, b) => (a + b) & 0xff, 0);
const withSum = (bytes) => Buffer.from([...bytes, sum8(bytes)]);
const bits = (v, start, end) => (v >>> start) & ((1 << (end - start)) - 1);
const le = (b, o, n) => { let v = 0; for (let i = 0; i < n; i++) v += b[o + i] * 2 ** (8 * i); return v; };
const signMag = (byte) => ((byte & 0x80) ? -(byte & 0x7f) : (byte & 0x7f));
const toSignMag = (v) => ((v < 0 ? 0x80 : 0) | (Math.abs(v) & 0x7f));

// ------------------------------------------------------------ identity
export function parseMac(text) {
  const hex = String(text ?? '').replace(/[^0-9a-fA-F]/g, '');
  return hex.length === 12 ? Buffer.from(hex, 'hex') : null;
}
export const mac3Of = (mac) => Buffer.from(mac.subarray(3, 6));

/** Manufacturer data of an identity advertisement (29 bytes). */
export function parseIdentityAdvert(data) {
  if (!data || data.length !== 29 || data[2] !== Type.ADVERT_IDENTITY) return null;
  const flagOk = (data[0] === 0xf6 && data[1] === 0x03) || (data[0] === 0x11 && data[1] === 0x02);
  if (!flagOk) return null;
  return {
    productId: data.subarray(4, 10).toString('hex').toUpperCase(),
    mac: Buffer.from(data.subarray(10, 16)),
    network: Buffer.from(data.subarray(17, 20)),
    name: data.subarray(20, 27).toString('utf8').trimEnd(),
  };
}

/** Simulator side: the manufacturer data of an identity advertisement. */
export function identityAdvert({ productId, mac, network, name }) {
  const d = Buffer.alloc(29);
  d[0] = 0xf6; d[1] = 0x03; d[2] = Type.ADVERT_IDENTITY;
  Buffer.from(productId, 'hex').copy(d, 4);
  Buffer.from(mac).copy(d, 10);
  Buffer.from(network).copy(d, 17);
  Buffer.from(String(name).padEnd(NAME_LENGTH, ' ').slice(0, NAME_LENGTH), 'latin1').copy(d, 20);
  d[28] = sum8(d.subarray(0, 28));
  return d;
}

// ------------------------------------------------------------ network frames
export const identifyFrame = (net) => withSum([Type.IDENTIFY, 0x06, ...net]);
export function parseIdentifyAck(data) {
  if (data.length < 7 || data[0] !== Type.IDENTIFY_ACK) return null;
  return { network: Buffer.from(data.subarray(2, 5)), ok: data[5] === 1 };
}

/** nodes: [{ mac3, nodeId }] */
export function joinFrame(net, nodes) {
  const body = nodes.flatMap((n) => [...n.mac3, n.nodeId]);
  return withSum([Type.JOIN, 4 * nodes.length + 6, ...net, ...body]);
}
export function parseJoinAck(data) {
  if (data.length < 11 || data[0] !== Type.JOIN_ACK) return null;
  return { network: Buffer.from(data.subarray(2, 5)), nodeId: data[5], mac3: Buffer.from(data.subarray(6, 9)) };
}

export const deleteFrame = (net, mac3) => withSum([Type.DELETE, 0x09, ...net, ...mac3]);
export function parseDeleteAck(data) {
  if (data.length < 10 || data[0] !== Type.DELETE_ACK) return null;
  return { mac3: Buffer.from(data.subarray(5, 8)), ok: data[8] === 1 };
}

// ------------------------------------------------------------ data frames
/** The 18-byte load of a data frame. */
function load(head, rest) {
  const b = Buffer.alloc(18);
  b[0] = head;
  Buffer.from(rest).copy(b, 1);
  b[17] = sum8(b.subarray(0, 17));
  return b;
}
const head = (op, block, area) => ((op << 7) | (block << 3) | (1 << 2) | area) & 0xff;

export const configReadLoad = (block, area = 0, readType = 0xff) => load(head(0, block, area), [readType]);
export const liveReadLoad = (block, area) => load(head(0, block, area), [0xff, 0xff, 0x00]);
export const liveWriteLoad = (block, area, mask, block14) =>
  load(head(1, block, area), [(mask >> 8) & 0xff, mask & 0xff, ...block14]);

/** Data frame for node ids 1..24. */
export function dataFrame(net, nodeIds, loadBytes) {
  let mask = 0;
  for (const id of nodeIds) mask |= 1 << (id - 1);
  return withSum([Type.DATA, 0x1b, ...net, (mask >> 16) & 0xff, (mask >> 8) & 0xff, mask & 0xff, ...loadBytes]);
}

/** A data acknowledgement notification (30 bytes). */
export function parseDataAck(data) {
  if (data.length < 30 || data[0] !== Type.DATA_ACK) return null;
  const body = data.subarray(9, 29);
  const kind = bits(body[0], 3, 7);
  const base = {
    network: Buffer.from(data.subarray(2, 5)), nodeId: data[5], mac3: Buffer.from(data.subarray(6, 9)),
    write: (body[0] & 0x80) !== 0, area: body[0] & 3,
  };
  if (kind <= 6) return { ...base, kind: 'config', block: kind, data: Buffer.from(body.subarray(1, 19)) };
  return { ...base, kind: 'live', block: kind, mask: (body[1] << 8) | body[2], data: Buffer.from(body.subarray(3, 17)) };
}

/** Build a data acknowledgement (used by the simulator). */
export function dataAck(net, nodeId, mac3, { kind, block, area, write = false, mask = 0xffff, data }) {
  const body = Buffer.alloc(20);
  body[0] = ((write ? 1 : 0) << 7) | (block << 3) | (1 << 2) | area;
  if (kind === 'config') Buffer.from(data).copy(body, 1, 0, 18);
  else { body[1] = (mask >> 8) & 0xff; body[2] = mask & 0xff; Buffer.from(data).copy(body, 3, 0, 14); }
  body[19] = sum8(body.subarray(0, 19));
  return withSum([Type.DATA_ACK, 0x1e, ...net, nodeId, ...mac3, ...body]);
}

// ------------------------------------------------------------ frequency
// The 14-bit code is tenths of a megahertz.
export const codeToMhz = (code) => code / 10;
export const mhzToCode = (mhz) => Math.round(mhz * 10);

// ------------------------------------------------------------ config blocks
export function unpackGeneralConfig(b) {
  return {
    nameSupport: (b[6] & 1) === 1,
    batterySupport: (b[5] & 0x80) !== 0,
    batteryTypes: [2, 3, 4, 5].map((bit) => ((b[8] >> bit) & 1) === 1),
  };
}
export function packGeneralConfig(c) {
  const b = Buffer.alloc(18);
  b[1] = 1 << 4;                                    // wireless work mode
  b[5] = c.batterySupport ? 0x80 : 0;
  b[6] = c.nameSupport ? 1 : 0;
  c.batteryTypes?.forEach((on, i) => { if (on) b[8] |= 1 << (i + 2); });
  return b;
}

/** Wireless config, area 1. Only page 0 is used here. */
export function unpackWtsConfig2(b) {
  const page = b[17] >> 4;
  if (page !== 0) return { page };
  return {
    page,
    frqStep: b[6] << 24 >> 24,
    frqMin: bits(le(b, 7, 2), 0, 14),
    frqMax: bits(le(b, 8, 3), 6, 20),
    lowcuts: LOWCUTS_HZ.filter((_, i) => ((b[11] >> i) & 1) === 1),
    lowcutSettable: (b[11] & 0x80) !== 0,
    rfPowers: RF_POWERS_MW.filter((_, i) => ((b[13] >> i) & 1) === 1),
  };
}
export function packWtsConfig2(c) {
  const b = Buffer.alloc(18);
  b[6] = c.frqStep & 0xff;
  const v = (c.frqMin & 0x3fff) + (c.frqMax & 0x3fff) * 2 ** 14;      // bits 0..13 from byte 7, 14..27
  b[7] = v & 0xff; b[8] = (v >>> 8) & 0xff; b[9] = (v >>> 16) & 0xff; b[10] = (v / 2 ** 24) & 0x0f;
  c.lowcuts.forEach((hz) => { b[11] |= 1 << LOWCUTS_HZ.indexOf(hz); });
  if (c.lowcutSettable) b[11] |= 0x80;
  c.rfPowers.forEach((mw) => { b[13] |= 1 << RF_POWERS_MW.indexOf(mw); });
  return b;
}

/** Wireless config, area 2: one page per channel. */
export function unpackWtsConfig3(b) {
  const w = le(b, 0, 2);
  return {
    channelCount: bits(w, 0, 5), channelIndex: bits(w, 5, 10), trx: bits(w, 14, 16),
    outputModes: OUTPUT_MODES.filter((_, i) => ((b[2] >> i) & 1) === 1),
    gainMin: signMag(b[3]), gainMax: signMag(b[4]), gainStep: b[5] & 0x7f,
    gainSupport: (b[6] & 1) === 1, channelSwitchSupport: (b[6] & 4) !== 0,
  };
}
export function packWtsConfig3(c) {
  const b = Buffer.alloc(18);
  const w = (c.channelCount & 31) | ((c.channelIndex & 31) << 5) | ((c.trx & 3) << 14);
  b[0] = w & 0xff; b[1] = w >> 8;
  c.outputModes.forEach((m) => { b[2] |= 1 << OUTPUT_MODES.indexOf(m); });
  b[3] = toSignMag(c.gainMin); b[4] = toSignMag(c.gainMax); b[5] = c.gainStep & 0x7f;
  b[6] = (c.gainSupport ? 1 : 0) | (c.channelSwitchSupport ? 4 : 0);
  return b;
}

// ------------------------------------------------------------ live blocks
const version = (byte) => `${byte >> 4}.${byte & 15}`;

export function unpackGeneralLive(b) {
  return { hardware: version(b[2]), firmware: version(b[3]) };
}
export function packGeneralLive(g) {
  const b = Buffer.alloc(14);
  const nib = (text) => { const [a, c] = String(text).split('.').map(Number); return ((a & 15) << 4) | (c & 15); };
  b[2] = nib(g.hardware); b[3] = nib(g.firmware);
  return b;
}

export function unpackGeneralLive2(b) {
  const w = le(b, 7, 3);
  return {
    name: b.subarray(0, NAME_LENGTH).toString('utf8').trimEnd(),
    batteryHours: bits(w, 0, 6), batteryMinutes: bits(w, 6, 12),
    batteryLevel: bits(w, 12, 15), charging: bits(w, 15, 16) === 1,
    showBatteryTime: bits(w, 19, 20) === 1,
    batteryType: b[10] >> 5,
  };
}
/** Simulator side: every field. */
export function packGeneralLive2Full(g) {
  const b = Buffer.alloc(14);
  Buffer.from(String(g.name).padEnd(NAME_LENGTH, ' ').slice(0, NAME_LENGTH), 'latin1').copy(b, 0);
  const w = (g.batteryHours & 63) | ((g.batteryMinutes & 63) << 6) | ((g.batteryLevel & 7) << 12)
    | ((g.charging ? 1 : 0) << 15) | ((g.showBatteryTime ? 1 : 0) << 19);
  b[7] = w & 0xff; b[8] = (w >> 8) & 0xff; b[9] = (w >> 16) & 0xff;
  b[10] = (g.batteryType & 7) << 5;
  return b;
}
/** A name write: the name, space-padded to seven, in an otherwise new block. */
export function packNameWrite(name) {
  const b = Buffer.alloc(14);
  const text = String(name ?? '').slice(0, NAME_LENGTH).padEnd(NAME_LENGTH, ' ');
  for (let i = 0; i < NAME_LENGTH; i++) b[i] = text.charCodeAt(i) & 0xff;
  b[9] = 1 << 4;
  return b;
}

const ON_OFF = ['nativeMonitor', 'remoteMonitor', 'denoise', 'mute', 'lowcut', 'sc', 'limiter'];

export function unpackWtsLive1(b) {
  const f = le(b, 3, 2);
  const p = le(b, 5, 3);
  const onOff = {};
  ON_OFF.forEach((k, i) => { onOff[k] = ((b[7] >> (i + 1)) & 1) === 1; });
  return {
    frequencyCode: bits(f, 0, 14), trx: bits(f, 14, 16),
    peakLeft: bits(p, 0, 6), peakRight: bits(p, 6, 12), channelIndex: bits(p, 12, 17),
    onOff,
    color: b[8] >> 3,
    gain: signMag(b[9]),
    rfMute: (b[10] & 1) === 1, rssi: bits(b[10], 1, 4), soundChannel: bits(b[10], 4, 7),
    sleep: bits(le(b, 10, 2), 7, 11), sleepMinutesLeft: bits(le(b, 11, 2), 3, 12),
    area: bits(le(b, 12, 2), 4, 12), subArea: b[13] >> 4,
  };
}
/** A new block with its default values and the given fields changed. */
export const newWtsLive1 = (over = {}) => ({
  timesync: 1, frequencyCode: 6300, trx: Trx.TX, peakLeft: 0, peakRight: 0, channelIndex: 0,
  onOff: Object.fromEntries(ON_OFF.map((k) => [k, false])), denoiseSwitch: 0, denoise: 0, color: 0,
  gain: 0, rfMute: false, rssi: 4, soundChannel: 2, sleep: 0, area: 253, subArea: 0, ...over,
});
export function packWtsLive1(l) {
  const b = Buffer.alloc(14);
  b[0] = l.timesync ?? 0;
  const f = (l.frequencyCode & 0x3fff) | ((l.trx & 3) << 14);
  b[3] = f & 0xff; b[4] = f >> 8;
  let mask = 0;
  ON_OFF.forEach((k, i) => { if (l.onOff?.[k]) mask |= 1 << i; });
  const p = (l.peakLeft & 63) | ((l.peakRight & 63) << 6) | ((l.channelIndex & 31) << 12) | (mask << 17);
  b[5] = p & 0xff; b[6] = (p >> 8) & 0xff; b[7] = (p >> 16) & 0xff;
  b[8] = ((l.denoiseSwitch ?? 0) & 1) | (((l.denoise ?? 0) & 3) << 1) | ((l.color & 31) << 3);
  b[9] = toSignMag(l.gain);
  b[10] = (l.rfMute ? 1 : 0) | ((l.rssi & 7) << 1) | ((l.soundChannel & 7) << 4) | ((l.sleep & 1) << 7);
  b[11] = (l.sleep >> 1) & 7;
  b[12] = (l.area & 15) << 4;
  b[13] = ((l.area >> 4) & 15) | ((l.subArea & 15) << 4);
  return b;
}
/** Simulator side: the remaining sleep time is not part of what a controller sends. */
export function packWtsLive1Full(l) {
  const b = packWtsLive1(l);
  const m = (l.sleepMinutesLeft ?? 0) & 0x1ff;
  b[11] |= (m & 31) << 3; b[12] |= (m >> 5) & 15;
  return b;
}

export function unpackWtsLive2(b) {
  return { lowcutHz: b[2] === 1 ? 75 : b[2], rfPowerMw: b[4], packetIndex: b[11] >> 5 };
}
/** A new block with its default values. */
export function packWtsLive2({ lowcutHz = 0, rfPowerMw = 0 } = {}) {
  const b = Buffer.alloc(14);
  b[2] = lowcutHz; b[4] = rfPowerMw;
  b[5] = 2;            // sound channel: left
  b[7] = 1 << 6;       // record status 5, low two bits
  b[8] = 1;            // record status 5, high bit
  return b;
}

/** Wireless live, area 2, normal page (per receiver channel). */
export function unpackWtsLive3(b) {
  const ext = b[13] & 15, index = (b[13] >> 4) & 7;
  if (ext === 1 && index === 1) return { extended: true };
  const f = le(b, 0, 2);
  if (bits(f, 14, 16) === Trx.IFB) return { ifb: true };
  const t = le(b, 3, 2);
  const c = le(b, 5, 3);
  return {
    frequencyCode: bits(f, 0, 14), trx: bits(f, 14, 16), gain: signMag(b[2]),
    batteryHours: bits(t, 0, 6), batteryMinutes: bits(t, 6, 12), charging: bits(t, 12, 13) === 1,
    channelIndex: bits(c, 0, 5), outputMode: bits(c, 5, 8), batteryLevel: bits(c, 8, 11),
    showBatteryTime: bits(c, 11, 12) === 1, channelOn: ((b[7] >> 4) & 1) === 1,
  };
}
/** A new block with its default values and the given fields changed. */
export const newWtsLive3 = (over = {}) => ({
  frequencyCode: 4500, trx: Trx.TX, gain: 0, batteryHours: 0, batteryMinutes: 0, charging: false,
  channelIndex: 0, outputMode: 1, channelOn: false, ...over,
});
export function packWtsLive3(l) {
  const b = Buffer.alloc(14);
  const f = (l.frequencyCode & 0x3fff) | ((l.trx & 3) << 14);
  b[0] = f & 0xff; b[1] = f >> 8;
  b[2] = toSignMag(l.gain);
  const t = (l.batteryHours & 63) | ((l.batteryMinutes & 63) << 6) | ((l.charging ? 1 : 0) << 12);
  b[3] = t & 0xff; b[4] = t >> 8;
  b[5] = ((l.channelIndex & 31) | ((l.outputMode & 7) << 5)) & 0xff;
  b[7] = (l.channelOn ? 1 : 0) << 4;
  return b;
}
/** Simulator side: battery level and the show-time flag are not part of what a controller sends. */
export function packWtsLive3Full(l) {
  const b = packWtsLive3(l);
  b[6] |= (l.batteryLevel & 7) | ((l.showBatteryTime ? 1 : 0) << 3);
  return b;
}

/**
 * A switch write sends the block last read back with one switch changed; the
 * remaining sleep time is not sent.
 */
export function switchWrite(lastBlock, name, on) {
  const b = Buffer.from(lastBlock);
  const bit = ON_OFF.indexOf(name) + 1;
  if (bit < 1) throw new Error(`unknown switch ${name}`);
  if (on) b[7] |= 1 << bit; else b[7] &= ~(1 << bit);
  b[11] &= 0x07; b[12] &= 0xf0;
  return b;
}
