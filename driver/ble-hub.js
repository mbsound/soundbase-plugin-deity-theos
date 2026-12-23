// The plugin's side of the Bluetooth bridge: one child process that owns the
// radio (bin/darwin/theos-ble), spoken to in JSON lines. The hub keeps the
// list of units heard advertising and hands out a link per unit.
//
// A link has the same shape as BleRpcClient (subscribe / write / 'notify' /
// 'close'), so the driver is the same over Bluetooth and over the simulator.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { parseIdentityAdvert } from './protocol.js';

const HELPER = fileURLToPath(new URL('../bin/darwin/theos-ble', import.meta.url));
const MOCK = fileURLToPath(new URL('./fake/fake-helper.mjs', import.meta.url));
const RETRY_MS = 30000;
const STATE_TEXT = {
  poweredOff: 'Bluetooth is turned off on this computer.',
  unauthorized: 'SoundBase is not allowed to use Bluetooth. Allow it in System Settings, Privacy & Security, Bluetooth.',
  unsupported: 'This computer has no Bluetooth LE.',
};

class BleLink extends EventEmitter {
  constructor(hub, unit) { super(); this.hub = hub; this.unit = unit; this.open = false; }
  async subscribe() {
    const reply = await this.hub.request('connect', { peripheral: this.unit.peripheral, timeoutMs: 15000 }, 17000);
    this.open = true;
    this.info = reply.info ?? null;
    this.hub.log?.(`connected ${this.unit.macText}: ${JSON.stringify(this.info)}`);
  }
  write(_char, data) { return this.hub.request('write', { peripheral: this.unit.peripheral, dataHex: Buffer.from(data).toString('hex') }); }
  close() {
    if (!this.open) return;
    this.open = false;
    this.hub.links.delete(this.unit.peripheral);
    this.hub.request('disconnect', { peripheral: this.unit.peripheral }).catch(() => {});
  }
}

export class BleHub extends EventEmitter {
  #child = null; #id = 0; #pending = new Map(); #scanning = false; #failedAt = 0; #failure = '';

  constructor({ log } = {}) {
    super();
    this.log = log;
    this.state = 'unknown';
    this.units = new Map();     // mac (hex) -> unit
    this.links = new Map();     // peripheral -> link
    this.odd = new Set();
  }

  get running() { return this.#child !== null; }

  /** Why Bluetooth cannot be used right now, or null. */
  get problem() { return STATE_TEXT[this.state] ?? null; }

  start() {
    if (this.#child) return;
    // a bridge that died is not started again straight away
    if (Date.now() - this.#failedAt < RETRY_MS) throw new Error(this.#failure);
    const mock = !!process.env.SB_DEITY_THEOS_MOCK;
    if (!mock && process.platform !== 'darwin') throw new Error('Bluetooth is only available on macOS in this version.');
    if (!mock && !existsSync(HELPER)) throw new Error('The Bluetooth bridge is missing from this plugin (bin/darwin/theos-ble).');
    const child = mock
      ? spawn(process.execPath, [MOCK], { stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(HELPER, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child = child;
    createInterface({ input: child.stdout }).on('line', (line) => this.#onLine(line));
    child.stderr.on('data', (d) => this.log?.(`bridge: ${String(d).trim()}`));
    const died = (reason) => { if (this.#child !== child) return; this.#failedAt = Date.now(); this.#failure = reason; this.#down(reason); };
    child.on('error', (err) => died(`The Bluetooth bridge could not be started: ${err.message}`));
    child.on('exit', (code, signal) => died(`The Bluetooth bridge stopped (${signal ?? code}).`));
    child.stdin.on('error', () => {});
  }

  stop() {
    const child = this.#child;
    if (!child) return;
    this.#child = null;
    child.removeAllListeners('exit');
    child.kill('SIGKILL');
    this.#down('Bluetooth was turned off for this plugin');
  }

  #down(reason) {
    this.#child = null;
    this.#scanning = false;
    for (const p of this.#pending.values()) p.reject(new Error(reason));
    this.#pending.clear();
    for (const link of this.links.values()) { link.open = false; link.emit('close'); }
    this.links.clear();
    this.units.clear();
    this.log?.(reason);
  }

  #onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.event === 'state') { this.state = m.state; this.log?.(`Bluetooth ${m.state}`); this.emit('state', m.state); return; }
    if (m.event === 'advert') return this.#onAdvert(m);
    if (m.event === 'notify') { this.links.get(m.peripheral)?.emit('notify', 'notify', Buffer.from(m.dataHex, 'hex')); return; }
    if (m.event === 'disconnect') {
      const link = this.links.get(m.peripheral);
      this.links.delete(m.peripheral);
      if (link) { link.open = false; link.emit('close'); }
      this.log?.(`disconnected ${m.peripheral}${m.error ? `: ${m.error}` : ''}`);
      return;
    }
    const p = this.#pending.get(m.id);
    if (!p) return;
    this.#pending.delete(m.id);
    if (m.state) this.state = m.state;
    if (m.ok) p.resolve(m); else p.reject(new Error(m.error || 'the Bluetooth bridge refused'));
  }

  #onAdvert(m) {
    const data = Buffer.from(m.mfgHex, 'hex');
    const identity = parseIdentityAdvert(data);
    if (!identity) {
      // other advertisement kinds from the same family: noted once each, for diagnostics
      const kind = `${data.length}:${data.subarray(0, 3).toString('hex')}`;
      if (!this.odd.has(kind)) { this.odd.add(kind); this.log?.(`advertisement ${m.peripheral} ${m.mfgHex}`); }
      return;
    }
    const mac = identity.mac.toString('hex');
    const known = this.units.get(mac);
    const unit = {
      ...identity, macText: mac.toUpperCase().replace(/(..)(?=.)/g, '$1:'),
      peripheral: m.peripheral, rssi: m.rssi, seen: Date.now(),
    };
    this.units.set(mac, unit);
    if (!known || !known.network.equals(unit.network) || known.name !== unit.name) {
      this.log?.(`unit ${unit.macText} ${unit.productId} "${unit.name}" network ${unit.network.toString('hex')} rssi ${unit.rssi}`);
    }
    this.emit('unit', unit);
  }

  request(op, args = {}, timeoutMs = 5000) {
    if (!this.#child) return Promise.reject(new Error('Bluetooth is not running'));
    const id = ++this.#id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`the Bluetooth bridge did not answer (${op})`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.#child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  async scan() {
    this.start();
    if (this.#scanning) return;
    this.#scanning = true;
    await this.request('scan', { on: true }).catch((err) => { this.#scanning = false; throw err; });
  }

  /** Units heard within the last maxAgeMs. */
  list(maxAgeMs = 15000) {
    const since = Date.now() - maxAgeMs;
    return [...this.units.values()].filter((u) => u.seen >= since);
  }

  /** The unit with this address, waiting for it to advertise if need be. */
  async find(mac, timeoutMs = 10000) {
    await this.scan();
    const key = mac.toString('hex');
    const until = Date.now() + timeoutMs;
    for (;;) {
      const unit = this.units.get(key);
      if (unit && Date.now() - unit.seen < 15000) return unit;
      if (this.problem) throw new Error(this.problem);
      if (Date.now() > until) throw new Error('The unit is not in Bluetooth range, or is switched off.');
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** A link to a unit that has been heard. */
  link(unit) {
    const link = new BleLink(this, unit);
    this.links.set(unit.peripheral, link);
    return link;
  }
}
