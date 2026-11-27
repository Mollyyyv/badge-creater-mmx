/*!
 * cdp-client.mjs — 极简 Chrome DevTools Protocol 客户端（ui-smoke / text-light-regression 共用）
 * 从 scripts/ui-smoke.mjs 抽出，避免两份 WebSocket 实现漂移。
 */
import http from 'node:http';
import crypto from 'node:crypto';

export class CdpSocket {
  constructor() {
    this.buf = Buffer.alloc(0);
    this.socket = null;
    this.handlers = { message: [], error: [], close: [] };
  }
  on(ev, fn) { (this.handlers[ev] || (this.handlers[ev] = [])).push(fn); }
  emit(ev, arg) { for (const fn of this.handlers[ev] || []) fn(arg); }
  connect(url) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      if (process.env.CDP_DEBUG) console.error('[cdp] connect ' + url);
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
          Origin: `http://127.0.0.1:${u.port}`,
        },
      });
      req.on('upgrade', (res, socket, head) => {
        if (process.env.CDP_DEBUG) console.error('[cdp] upgrade status=' + res.statusCode);
        if (res.statusCode !== 101) { reject(new Error('WS status ' + res.statusCode)); return; }
        this.socket = socket;
        socket.setNoDelay(true);
        socket.on('data', d => this._onData(d));
        socket.on('close', () => {
          if (process.env.CDP_DEBUG) console.error('[cdp] socket close');
          this.emit('close', { code: 1006 });
        });
        socket.on('error', e => {
          if (process.env.CDP_DEBUG) console.error('[cdp] socket error ' + e.message);
          this.emit('error', e);
        });
        if (head && head.length) this._onData(head);
        resolve();
      });
      req.on('response', res => { reject(new Error('WS response ' + res.statusCode)); res.resume(); });
      req.on('error', reject);
      req.end();
    });
  }
  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2)); off = 10;
      }
      let mask = null;
      if (masked) {
        if (this.buf.length < off + 4) return;
        mask = this.buf.subarray(off, off + 4); off += 4;
      }
      if (this.buf.length < off + len) return;
      let payload = this.buf.subarray(off, off + len);
      if (mask) {
        const p = Buffer.from(payload);
        for (let i = 0; i < p.length; i++) p[i] ^= mask[i % 4];
        payload = p;
      }
      this.buf = this.buf.subarray(off + len);
      if (process.env.CDP_DEBUG) console.error('[cdp] frame op=' + opcode + ' len=' + len + ' ' + payload.toString('utf8').slice(0, 100));
      if (opcode === 1) this.emit('message', payload.toString('utf8'));
      else if (opcode === 8) {
        this.emit('close', { code: payload.length >= 2 ? payload.readUInt16BE(0) : 1000 });
        try { this.socket.destroy(); } catch (e) { /* ignore */ }
        return;
      } else if (opcode === 9) this._sendFrame(0xA, payload);
    }
  }
  _sendFrame(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return;
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    const len = data.length;
    let header;
    if (len < 126) header = Buffer.alloc(2);
    else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
    header[0] = 0x80 | opcode;
    header[1] |= 0x80;
    const mask = crypto.randomBytes(4);
    const masked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
  send(text) { this._sendFrame(1, text); }
  close() {
    try { this._sendFrame(8, Buffer.from([0x03, 0xe8])); } catch (e) { /* ignore */ }
    try { this.socket.destroy(); } catch (e) { /* ignore */ }
  }
}

export function cdp(wsUrl) {
  const ws = new CdpSocket();
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.on('message', text => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { console.error('WS bad message', String(text).slice(0, 120)); return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const ready = ws.connect(wsUrl);
  ws.on('error', e => console.error('WS error', e.message || e));
  ws.on('close', e => console.error('WS closed', e.code, e.reason));
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const mid = ++id;
      const timer = setTimeout(() => { pending.delete(mid); reject(new Error('CDP timeout: ' + method)); }, 15000);
      pending.set(mid, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
    });
  }
  async function evalJs(expression) {
    const r = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.text || '') + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }
  return { ws, ready, send, evalJs, events };
}

