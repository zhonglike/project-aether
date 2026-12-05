// M34 WebSocket transport: minimal RFC6455 implementation (server +
// Node client) with zero dependencies. Browser clients use the native
// WebSocket API through the client SDK's socket adapter; this module
// serves the server side and Node-based tests.
//
// Scope: text messages (JSON), ping/pong, close handshake, fragmented
// message reassembly, client masking enforced. No permessage-deflate.
import * as http from 'node:http';
import * as net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import type { ServerConnection } from './server.js';
import type { ClientSocket, TransportListener } from './transport.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 4 * 1024 * 1024;
let connSeq = 0;

function acceptKey(key: string): string {
  return createHash('sha1').update(key + GUID).digest('base64');
}

function encodeFrame(opcode: number, payload: Buffer, mask: boolean): Buffer {
  const len = payload.length;
  let headLen = 2;
  if (len >= 65536) headLen += 8; else if (len >= 126) headLen += 2;
  if (mask) headLen += 4;
  const buf = Buffer.alloc(headLen + len);
  buf[0] = 0x80 | opcode;
  let off = 1;
  if (len < 126) { buf[off++] = (mask ? 0x80 : 0) | len; }
  else if (len < 65536) { buf[off++] = (mask ? 0x80 : 0) | 126; buf.writeUInt16BE(len, off); off += 2; }
  else { buf[off++] = (mask ? 0x80 : 0) | 127; buf.writeBigUInt64BE(BigInt(len), off); off += 8; }
  if (mask) {
    const key = randomBytes(4);
    key.copy(buf, off); off += 4;
    for (let i = 0; i < len; i++) buf[off + i] = payload[i]! ^ key[i % 4]!;
  } else {
    payload.copy(buf, off);
  }
  return buf;
}

interface WsFrame { fin: boolean; opcode: number; payload: Buffer }

class WsFrameParser {
  private buf = Buffer.alloc(0);
  constructor(private expectMask: boolean) {}
  push(chunk: Buffer): WsFrame[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: WsFrame[] = [];
    for (;;) {
      if (this.buf.length < 2) break;
      const b0 = this.buf[0]!, b1 = this.buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      if (this.expectMask && !masked) throw new Error('unmasked client frame');
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) { if (this.buf.length < off + 2) break; len = this.buf.readUInt16BE(off); off += 2; }
      else if (len === 127) { if (this.buf.length < off + 8) break; len = Number(this.buf.readBigUInt64BE(off)); off += 8; }
      if (len > MAX_PAYLOAD) throw new Error('ws payload too large');
      let maskKey: Buffer | null = null;
      if (masked) { if (this.buf.length < off + 4) break; maskKey = this.buf.subarray(off, off + 4); off += 4; }
      if (this.buf.length < off + len) break;
      const payload = Buffer.from(this.buf.subarray(off, off + len));
      if (maskKey) for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ maskKey[i % 4]!;
      this.buf = this.buf.subarray(off + len);
      out.push({ fin, opcode, payload });
    }
    return out;
  }
}

function wrapWs(socket: net.Socket, isServer: boolean): { send: (d: string) => void; close: () => void; onMessage: (cb: (d: string) => void) => void; onClose: (cb: () => void) => void } {
  const parser = new WsFrameParser(isServer);
  const msgCbs: ((d: string) => void)[] = [];
  const closeCbs: (() => void)[] = [];
  let fragments: Buffer[] = [];
  let closed = false;
  const sendFrame = (opcode: number, payload: Buffer): void => {
    try { socket.write(encodeFrame(opcode, payload, !isServer)); } catch { /* dead */ }
  };
  socket.on('data', (chunk: Buffer) => {
    let frames: WsFrame[];
    try { frames = parser.push(chunk); } catch { socket.destroy(); return; }
    for (const f of frames) {
      if (f.opcode === 0x8) { // close
        sendFrame(0x8, Buffer.alloc(0));
        socket.end();
        return;
      }
      if (f.opcode === 0x9) { sendFrame(0xa, f.payload); continue; } // ping -> pong
      if (f.opcode === 0xa) continue;
      if (f.opcode === 0x1 || f.opcode === 0x2 || f.opcode === 0x0) {
        fragments.push(f.payload);
        if (f.fin) {
          const data = Buffer.concat(fragments).toString('utf8');
          fragments = [];
          for (const cb of msgCbs) cb(data);
        }
      }
    }
  });
  socket.on('close', () => { if (!closed) { closed = true; for (const cb of closeCbs) cb(); } });
  socket.on('error', () => { /* close follows */ });
  return {
    send: (d) => sendFrame(0x1, Buffer.from(d, 'utf8')),
    close: () => { sendFrame(0x8, Buffer.alloc(0)); try { socket.end(); } catch { /* dead */ } },
    onMessage: (cb) => { msgCbs.push(cb); },
    onClose: (cb) => { closeCbs.push(cb); },
  };
}

export function listenWs(port: number, host = '127.0.0.1'): Promise<TransportListener> {
  return new Promise((resolve, reject) => {
    const cbs: ((c: ServerConnection) => void)[] = [];
    const server = http.createServer((_req, res) => { res.writeHead(426); res.end('websocket only'); });
    server.on('upgrade', (req, socket, head) => {
      const key = req.headers['sec-websocket-key'];
      if (typeof key !== 'string') { socket.destroy(); return; }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
      );
      const w = wrapWs(socket as net.Socket, true);
      const conn: ServerConnection = { id: `ws-${++connSeq}`, ...w };
      for (const cb of cbs) cb(conn);
      if (head && head.length) socket.unshift(head);
    });
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({
        port: typeof addr === 'object' && addr ? addr.port : port,
        onConnection: (cb) => { cbs.push(cb); },
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

export function connectWs(url: string, timeoutMs = 10000): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const port = u.port ? Number(u.port) : 80;
    const socket = net.connect({ host: u.hostname, port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`ws connect timeout ${url}`)); }, timeoutMs);
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    socket.once('connect', () => {
      const key = randomBytes(16).toString('base64');
      socket.write(
        `GET ${u.pathname || '/'} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
      let head = Buffer.alloc(0);
      const onData = (chunk: Buffer): void => {
        head = Buffer.concat([head, chunk]);
        const idx = head.indexOf('\r\n\r\n');
        if (idx < 0) return;
        socket.removeListener('data', onData);
        const statusLine = head.subarray(0, idx).toString('utf8').split('\r\n')[0] ?? '';
        if (!statusLine.includes('101')) { clearTimeout(timer); socket.destroy(); reject(new Error(`ws upgrade failed: ${statusLine}`)); return; }
        clearTimeout(timer);
        const client = wrapWs(socket, false);
        const rest = head.subarray(idx + 4);
        if (rest.length) socket.unshift(rest);
        resolve(client);
      };
      socket.on('data', onData);
    });
  });
}
