// DuoScroll dev server: static files + WebSocket room relay on one port.
// Usage: PORT=8787 node server/relay.mjs
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8787;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.normalize(path.join(ROOT, urlPath));
    if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    // Keep server code and dependencies out of the static site.
    const rel = path.relative(ROOT, file).split(path.sep)[0];
    if (rel === 'node_modules' || rel === 'server' || rel.startsWith('.')) {
      res.writeHead(404).end('Not found');
      return;
    }
    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      file = path.join(file, 'index.html');
      info = await stat(file).catch(() => null);
    }
    if (!info?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (err) {
    res.writeHead(500).end('Server error');
  }
});

// room name -> Map<WebSocket, me>
const rooms = new Map();

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function presence(room) {
  const members = rooms.get(room);
  if (!members) return;
  const list = [...members.values()];
  for (const ws of members.keys()) send(ws, { type: 'presence', list });
}

function leave(ws) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  const members = rooms.get(room);
  if (!members) return;
  members.delete(ws);
  if (members.size === 0) rooms.delete(room);
  else presence(room);
}

const wss = new WebSocketServer({ server, path: '/relay', maxPayload: 1 << 20 });

wss.on('connection', (ws) => {
  ws.room = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'join' && typeof m.room === 'string' && m.room) {
      leave(ws);
      ws.room = m.room.slice(0, 64);
      if (!rooms.has(ws.room)) rooms.set(ws.room, new Map());
      rooms.get(ws.room).set(ws, m.me && typeof m.me === 'object' ? m.me : {});
      presence(ws.room);
    } else if (m.type === 'track' && ws.room && m.me && typeof m.me === 'object') {
      rooms.get(ws.room)?.set(ws, m.me);
      presence(ws.room);
    } else if (m.type === 'msg' && ws.room) {
      const out = JSON.stringify({ type: 'msg', data: m.data });
      for (const peer of rooms.get(ws.room)?.keys() || []) {
        if (peer !== ws && peer.readyState === peer.OPEN) peer.send(out);
      }
    }
  });
  ws.on('close', () => leave(ws));
  ws.on('error', () => leave(ws));
});

// Drop dead sockets so presence stays accurate.
const ping = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on('close', () => clearInterval(ping));

server.listen(PORT, () => {
  console.log(`DuoScroll dev server on http://localhost:${PORT}/  (relay: ws://localhost:${PORT}/relay)`);
});
