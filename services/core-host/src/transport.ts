// IPC transport abstraction (WIN-FIX-3).
//
// Unix domain sockets are the Linux/macOS default. Windows has no
// AF_UNIX path usable here (net.listen(<unix path>) fails EACCES), so
// win32 uses TCP on 127.0.0.1 with an ephemeral port. The discovery
// file records the endpoint as tcp://127.0.0.1:<port> plus a random
// per-host auth token that the handshake must present; the backend
// parses both endpoint forms (see services/backend/app/ipc.py).
//
// Forcing TCP on Linux (tests, debugging): --transport tcp or
// AETHER_IPC_TRANSPORT=tcp.
export type IpcTransport = 'unix' | 'tcp';

export interface TransportChoice {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** Explicit --transport argument, wins over env and platform. */
  arg?: string | undefined;
}

export function resolveTransport(choice: TransportChoice = {}): IpcTransport {
  const fromArg = normalize(choice.arg);
  if (fromArg) return fromArg;
  const env = choice.env ?? process.env;
  const fromEnv = normalize(env['AETHER_IPC_TRANSPORT']);
  if (fromEnv) return fromEnv;
  const platform = choice.platform ?? process.platform;
  return platform === 'win32' ? 'tcp' : 'unix';
}

function normalize(value: string | undefined): IpcTransport | null {
  if (value === 'tcp') return 'tcp';
  if (value === 'unix') return 'unix';
  return null;
}

export function formatTcpEndpoint(port: number): string {
  return `tcp://127.0.0.1:${port}`;
}

export function isTcpEndpoint(endpoint: string): boolean {
  return endpoint.startsWith('tcp://');
}

/** Parse tcp://host:port; returns null for non-TCP endpoints. */
export function parseTcpEndpoint(endpoint: string): { host: string; port: number } | null {
  const m = /^tcp:\/\/([^/:]+):(\d+)$/.exec(endpoint.trim());
  if (!m) return null;
  const port = parseInt(m[2]!, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: m[1]!, port };
}
