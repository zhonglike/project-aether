// Project Aether 2.0 — Windows deployment static web server + API proxy.
//
// Serves the built editor (apps/editor/dist) at /, the player
// (apps/player/dist) at /player/, and proxies /api/* to the Python
// backend. Node built-ins only — no extra dependencies, so a Windows
// deployment works without nginx/IIS. Binds 127.0.0.1 by default.
//
// Environment:
//   AETHER_INSTALL_DIR   repository/install root (default: cwd)
//   AETHER_WEB_HOST      bind host   (default 127.0.0.1)
//   AETHER_WEB_PORT      bind port   (default 8080)
//   AETHER_BACKEND_HOST  backend     (default 127.0.0.1)
//   AETHER_BACKEND_PORT  backend     (default 8000)
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';

const installDir = path.resolve(process.env.AETHER_INSTALL_DIR || process.cwd());
const webHost = process.env.AETHER_WEB_HOST || '127.0.0.1';
const webPort = Number.parseInt(process.env.AETHER_WEB_PORT || '8080', 10);
const backendHost = process.env.AETHER_BACKEND_HOST || '127.0.0.1';
const backendPort = Number.parseInt(process.env.AETHER_BACKEND_PORT || '8000', 10);

const editorRoot = path.join(installDir, 'apps', 'editor', 'dist');
const playerRoot = path.join(installDir, 'apps', 'player', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function log(message) {
  console.log(`[aether-web] ${new Date().toISOString()} ${message}`);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function proxyApi(req, res) {
  const headers = { ...req.headers, host: `${backendHost}:${backendPort}` };
  const upstream = http.request(
    { host: backendHost, port: backendPort, path: req.url, method: req.method, headers },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  // Long-running engine operations (world generation, perf runs) can take
  // minutes; allow generous time but never hang forever.
  upstream.setTimeout(310000, () => {
    upstream.destroy(new Error('backend request timed out'));
  });
  upstream.on('error', (err) => {
    log(`proxy error ${req.method} ${req.url}: ${err.message}`);
    if (!res.headersSent) sendText(res, 502, `backend unavailable: ${err.message}`);
    else res.end();
  });
  req.pipe(upstream);
}

function serveStatic(req, res, root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    sendText(res, 400, 'bad path');
    return;
  }
  const rel = decoded.replace(/^\/+/, '');
  let filePath = path.resolve(root, rel);
  // Path traversal guard: the resolved file must stay under root.
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    sendText(res, 403, 'forbidden');
    return;
  }
  fs.stat(filePath, (statErr, stat) => {
    if (!statErr && stat.isDirectory()) filePath = path.join(filePath, 'index.html');
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        // SPA fallback: unknown non-asset routes get index.html.
        const indexPath = path.join(root, 'index.html');
        if (path.extname(rel) === '' && fs.existsSync(indexPath)) {
          filePath = indexPath;
        } else {
          sendText(res, 404, 'not found');
          return;
        }
      }
      const ext = path.extname(filePath).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      const isIndex = path.basename(filePath) === 'index.html';
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': isIndex ? 'no-cache' : 'public, max-age=3600',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath);
      stream.on('error', (streamErr) => {
        log(`static error ${filePath}: ${streamErr.message}`);
        if (!res.headersSent) sendText(res, 500, 'read error');
        else res.end();
      });
      stream.pipe(res);
    });
  });
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/api' || urlPath.startsWith('/api/')) {
    proxyApi(req, res);
    return;
  }
  if (urlPath === '/player' || urlPath.startsWith('/player/')) {
    serveStatic(req, res, playerRoot, urlPath.slice('/player'.length) || '/');
    return;
  }
  serveStatic(req, res, editorRoot, urlPath);
});

server.on('error', (err) => {
  log(`server error: ${err.message}`);
  process.exit(1);
});

server.listen(webPort, webHost, () => {
  log(`serving editor=${editorRoot}`);
  log(`serving player=${playerRoot} at /player/`);
  log(`proxying /api to http://${backendHost}:${backendPort}`);
  log(`listening on http://${webHost}:${webPort}/`);
});
