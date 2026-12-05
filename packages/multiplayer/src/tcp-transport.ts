// M34 TCP transport: 4-byte big-endian length-prefixed UTF-8 JSON
// frames over node:net. Used by native/headless clients and the
// multi-process E2E. Platform-neutral (Node net is the same on Linux
// and Windows; the M17 TCP IPC lessons apply: bind loopback by
// default, explicit host for LAN).
import * as net from 'node:net';
import type { ServerConnection } from './server.js';
import type { ClientSocket, TransportListener } from './transport.js';

const MAX_FRAME = 4 * 1024 * 1024;
let connSeq = 0;

function frameBuffer(data: string): Buffer {
  const body = Buffer.from(data, 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  return Buffer.concat([head, body]);
}

class FrameReader {
  private buf = Buffer.alloc(0);
  push(chunk: Buffer): string[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: string[] = [];
    for (;;) {
      if (this.buf.length < 4) break;
      const len = this.buf.readUInt32BE(0);
      if (len > MAX_FRAME) throw new Error(`frame too large: ${len}`);
      if (this.buf.length < 4 + len) break;
      out.push(this.buf.subarray(4, 4 + len).toString('utf8'));
      this.buf = this.buf.subarray(4 + len);
    }
    return out;
  }
}

function wrapSocket(socket: net.Socket): { send: (d: string) => void; close: () => void; onMessage: (cb: (d: string) => void) => void; onClose: (cb: () => void) => void } {
  const reader = new FrameReader();
  const msgCbs: ((d: string) => void)[] = [];
  const closeCbs: (() => void)[] = [];
  socket.setNoDelay(true);
  socket.on('data', (chunk: Buffer) => {
    try {
      for (const m of reader.push(chunk)) for (const cb of msgCbs) cb(m);
    } catch { socket.destroy(); }
  });
  socket.on('close', () => { for (const cb of closeCbs) cb(); });
  socket.on('error', () => { /* close follows */ });
  return {
    send: (d) => { try { socket.write(frameBuffer(d)); } catch { /* dead */ } },
    close: () => { try { socket.end(); socket.destroy(); } catch { /* dead */ } },
    onMessage: (cb) => { msgCbs.push(cb); },
    onClose: (cb) => { closeCbs.push(cb); },
  };
}

export function listenTcp(port: number, host = '127.0.0.1'): Promise<TransportListener> {
  return new Promise((resolve, reject) => {
    const cbs: ((c: ServerConnection) => void)[] = [];
    const server = net.createServer((socket) => {
      const w = wrapSocket(socket);
      const conn: ServerConnection = { id: `tcp-${++connSeq}`, ...w };
      for (const cb of cbs) cb(conn);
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

export function connectTcp(host: string, port: number, timeoutMs = 10000): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`tcp connect timeout ${host}:${port}`)); }, timeoutMs);
    socket.once('error', (e) => { clearTimeout(timer); reject(e); });
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(wrapSocket(socket));
    });
  });
}
