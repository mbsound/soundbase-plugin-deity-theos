// The transport boundary between the SoundBase plugin and the BLE radio.
//
// BLE is not a byte stream — it is characteristic read/write/notify. So the
// plugin and the thing that owns the radio speak a tiny JSON-lines RPC over a
// socket-like stream (the same `write`/`destroy`/'data'/'close' object the
// template's Link.open() already consumes):
//
//   ->  {"id":1,"op":"subscribe","char":"notify"}
//   <-  {"id":1,"ok":true}
//   ->  {"id":2,"op":"write","char":"write","dataHex":"a006ffffffa3","withResponse":false}
//   <-  {"id":2,"ok":true}
//   <-  {"event":"notify","char":"notify","dataHex":"b8..."}
//
// Offline, the other end is the simulator over TCP. On real hardware it is a
// worker child process that owns the radio. The driver code is identical for both.

import { EventEmitter } from 'node:events';

export class BleRpcClient extends EventEmitter {
  #stream;
  #buf = '';
  #id = 0;
  #pending = new Map();

  /** @param {{write:Function,destroy:Function,on:Function}} stream socket-like */
  constructor(stream) {
    super();
    this.#stream = stream;
    stream.on('data', (d) => this.#onData(d));
    stream.on('close', () => {
      for (const { reject } of this.#pending.values()) reject(new Error('transport closed'));
      this.#pending.clear();
      this.emit('close');
    });
    stream.on('error', (e) => this.emit('error', e));
  }

  #onData(chunk) {
    this.#buf += chunk.toString('utf8');
    let nl;
    while ((nl = this.#buf.indexOf('\n')) >= 0) {
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.event === 'notify') {
        this.emit('notify', msg.char, hexToBuf(msg.dataHex));
        continue;
      }
      const p = this.#pending.get(msg.id);
      if (!p) continue;
      this.#pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.dataHex != null ? hexToBuf(msg.dataHex) : Buffer.alloc(0));
      else p.reject(new Error(msg.error || 'rpc error'));
    }
  }

  #send(op, extra, timeoutMs = 6000) {
    const id = ++this.#id;
    const line = JSON.stringify({ id, op, ...extra }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`rpc ${op} timed out`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.#stream.write(line);
    });
  }

  read(char) { return this.#send('read', { char }); }
  write(char, data, withResponse = true) {
    return this.#send('write', { char, dataHex: bufToHex(data), withResponse });
  }
  subscribe(char) { return this.#send('subscribe', { char }); }

  close() { try { this.#stream.destroy(); } catch {} }
}

export const bufToHex = (b) => Buffer.from(b).toString('hex');
export const hexToBuf = (h) => Buffer.from(h || '', 'hex');
