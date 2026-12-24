// Smoke test: starts the dev relay, launches headless Chromium (bundled by
// @sparticuz/chromium), checks the static page loads, fake media works, and two
// pages see each other in the same relay room.
// Usage: node tests/smoke-relay.mjs   (PORT env optional, default 8799)
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sparticuz from '@sparticuz/chromium';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8799;
const BASE = `http://localhost:${PORT}`;

export async function launchBrowser() {
  return chromium.launch({
    executablePath: await sparticuz.executablePath(), // unpacks to /tmp/chromium once
    headless: true,
    args: [
      '--no-sandbox',
      '--no-zygote',
      '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
}

// Placeholder index.html only if the real one doesn't exist; removed afterwards.
const INDEX = path.join(ROOT, 'index.html');
const PLACEHOLDER = '<!doctype html><title>duoscroll-smoke-placeholder</title>\n';
let madePlaceholder = false;
if (!existsSync(INDEX)) {
  writeFileSync(INDEX, PLACEHOLDER, { flag: 'wx' });
  madePlaceholder = true;
}

const server = spawn(process.execPath, [path.join(ROOT, 'server/relay.mjs')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => d.toString().includes('DuoScroll dev server') && resolve());
  server.on('exit', (c) => reject(new Error(`relay exited early (${c})`)));
  setTimeout(() => reject(new Error('relay did not start')), 10000);
});

let browser;
let ok = false;
try {
  browser = await launchBrowser();
  console.log('browser', browser.version());
  const ctx = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const a = await ctx.newPage();
  const b = await ctx.newPage();

  const resp = await a.goto(BASE + '/');
  console.log('GET /', resp.status(), resp.headers()['content-type'], 'title:', JSON.stringify(await a.title()));
  await b.goto(BASE + '/');

  const tracks = await a.evaluate(async () => {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    const kinds = s.getTracks().map((t) => t.kind);
    s.getTracks().forEach((t) => t.stop());
    return kinds;
  });
  console.log('fake media tracks:', tracks.join(','));

  // Opens a relay socket in the page and records everything it receives.
  const join = (page, id, name) =>
    page.evaluate(({ id, name }) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${location.host}/relay`);
      window.__got = [];
      window.__ws = ws;
      ws.onmessage = (e) => window.__got.push(JSON.parse(e.data));
      ws.onerror = () => reject(new Error('ws error'));
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'join', room: 'SMOKE1', me: { id, name, joinedAt: Date.now() } }));
        resolve();
      };
    }), { id, name });

  await join(a, 'a1', 'Alice');
  await join(b, 'b1', 'Bob');
  const waitPresence = (page, n) =>
    page.waitForFunction((n) => window.__got.some((m) => m.type === 'presence' && m.list.length === n), n);
  await waitPresence(a, 2);
  await waitPresence(b, 2);
  const names = await a.evaluate(() => window.__got.filter((m) => m.type === 'presence').at(-1).list.map((p) => p.name));
  console.log('presence seen by A:', names.join(','));

  await a.evaluate(() => window.__ws.send(JSON.stringify({ type: 'msg', data: { kind: 'scroll', index: 3 } })));
  await b.waitForFunction(() => window.__got.some((m) => m.type === 'msg' && m.data?.index === 3));
  const echoed = await a.evaluate(() => window.__got.some((m) => m.type === 'msg'));
  console.log('msg forwarded to B: yes; echoed back to A:', echoed ? 'YES (bad)' : 'no');

  await b.close();
  await a.waitForFunction(() => {
    const p = window.__got.filter((m) => m.type === 'presence').at(-1);
    return p && p.list.length === 1;
  });
  console.log('presence after B left: 1 member');
  ok = !echoed && tracks.length === 2;
} catch (err) {
  console.error('SMOKE FAILED:', err);
} finally {
  await browser?.close();
  server.kill();
  if (madePlaceholder && existsSync(INDEX) && readFileSync(INDEX, 'utf8') === PLACEHOLDER) unlinkSync(INDEX);
}
console.log(ok ? 'SMOKE OK' : 'SMOKE FAILED');
process.exit(ok ? 0 : 1);
