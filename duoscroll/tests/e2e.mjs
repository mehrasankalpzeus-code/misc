// End-to-end test: two separate browser contexts in one room through the dev relay.
// Uses ?fake=1 players (YouTube/TikTok are not reachable from CI sandboxes).
// Run: npm test   (screenshots go to tests/shots/)
import { chromium } from 'playwright';
import sparticuz from '@sparticuz/chromium';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = process.env.PORT || 8790;
const BASE = `http://localhost:${PORT}/`;
const RELAY = `ws://localhost:${PORT}/relay`;
const shots = path.join(root, 'tests', 'shots');
mkdirSync(shots, { recursive: true });

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch {} await sleep(100); } return false; }

const server = spawn(process.execPath, [path.join(root, 'server', 'relay.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('DuoScroll dev server') && res()));

const browser = await chromium.launch({
  executablePath: await sparticuz.executablePath(), headless: true,
  args: ['--no-sandbox', '--no-zygote', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['microphone'] };
const ctxA = await browser.newContext(phone);
const ctxB = await browser.newContext(phone);
const A = await ctxA.newPage(), B = await ctxB.newPage();
for (const [n, p] of [['A', A], ['B', B]]) p.on('pageerror', (e) => { console.log(`pageerror ${n}:`, e.message); failed++; });

const duo = (p, expr) => p.evaluate(expr);
const vid = (p) => duo(p, () => window.__duo.stage.item && window.__duo.stage.item.vid);
const idx = (p) => duo(p, () => window.__duo.S.index);
const driving = (p) => duo(p, () => window.__duo.isDriver());

try {
  await A.goto(`${BASE}?fake=1&relay=${RELAY}`);
  await A.screenshot({ path: path.join(shots, 'home-phone.png') });
  await A.fill('#nameInput', 'Sankalp');
  await A.click('#goBtn');
  await A.waitForSelector('body.in-room');
  const code = new URL(A.url()).searchParams.get('room');
  ok(/^[A-Z0-9]{6}$/.test(code), 'room created with code ' + code);
  ok(await driving(A), 'creator drives');

  await B.goto(`${BASE}?room=${code}&fake=1&relay=${RELAY}`);
  ok(await B.isVisible('#joinTitle'), 'invite link opens the join screen');
  await B.fill('#nameInput', 'Riya');
  await B.click('#joinBtnAlias');
  await B.waitForSelector('body.in-room');
  ok(await until(async () => (await vid(B)) && (await vid(B)) === (await vid(A))), 'joiner lands on the same reel');
  ok(await until(async () => (await duo(B, () => window.__duo.S.members.length)) === 2), 'both see 2 people');
  ok(!(await driving(B)), 'joiner is not driving');

  // Driver scrolls down twice with swipe-equivalent keys
  await A.keyboard.press('ArrowDown'); await sleep(450); await A.keyboard.press('ArrowDown');
  ok(await until(async () => (await idx(B)) === 2 && (await vid(B)) === (await vid(A))), 'driver scroll moves the friend (index 2)');
  // Real swipe gesture on the driver's screen
  await sleep(500);
  await A.mouse.move(200, 500); await A.mouse.down(); await A.mouse.move(200, 380, { steps: 5 }); await A.mouse.move(200, 250, { steps: 5 }); await A.mouse.up();
  ok(await until(async () => (await idx(B)) === 3), 'swipe up on driver moves both to index 3');

  // Pause / play sync
  await A.click('#playBtn');
  ok(await until(async () => !(await duo(B, () => window.__duo.stage.playing))), 'pause syncs');
  await A.click('#playBtn');
  ok(await until(async () => await duo(B, () => window.__duo.stage.playing)), 'play syncs');
  await sleep(3200);
  const [ta, tb] = [await duo(A, () => window.__duo.stage.time()), await duo(B, () => window.__duo.stage.time())];
  ok(Math.abs(ta - tb) < 1.5, `playback time in sync (A ${ta.toFixed(2)}s, B ${tb.toFixed(2)}s)`);

  // Follower can't scroll
  await B.keyboard.press('ArrowDown'); await sleep(700);
  ok((await idx(B)) === 3 && (await idx(A)) === 3, 'friend cannot scroll while not driving');

  // Hand-off: friend asks, driver gives
  await B.click('#askBtn');
  await A.waitForSelector('.toast button', { timeout: 4000 });
  await A.screenshot({ path: path.join(shots, 'driver-ask.png') });
  await A.click('.toast button');
  ok(await until(() => driving(B)), 'control handed to friend');
  ok(!(await driving(A)), 'old driver is now following');
  await sleep(400); await B.keyboard.press('ArrowDown');
  ok(await until(async () => (await idx(A)) === 4 && (await vid(A)) === (await vid(B))), 'new driver scroll moves the old driver');

  // Chat
  await A.click('#chatBtn');
  await A.fill('#chatInput', 'this one is so cursed');
  await A.press('#chatInput', 'Enter');
  ok(await until(async () => (await B.textContent('#floats')).includes('so cursed')), 'chat shows as a floating message for friend');
  ok(await until(async () => (await B.textContent('#chatBadge')) === '1'), 'unread badge shows 1');
  await A.click('#scrim');

  // Reactions
  await B.click('#reactBtn'); await B.click('#reactRow button >> nth=1');
  ok(await until(async () => (await A.locator('.burst').count()) > 0), 'reaction bursts on the other screen');

  // Add a link (friend is driver now; A adds as follower)
  await A.click('#addBtn');
  await A.fill('#linkInput', 'nope');
  await A.press('#linkInput', 'Enter');
  ok((await A.textContent('#linkErr')).length > 0, 'bad link shows an error');
  await A.fill('#linkInput', 'https://www.tiktok.com/@scout2015/video/6718335390845095173');
  await A.press('#linkInput', 'Enter');
  ok(await until(async () => (await duo(A, () => { const S = window.__duo.S; return S.queue[S.index + 1] && S.queue[S.index + 1].src; })) === 'tt'), 'added TikTok is up next for everyone');
  await B.keyboard.press('ArrowDown');
  ok(await until(async () => (await vid(A)) === '6718335390845095173'), 'both moved to the added TikTok');

  // Voice
  await A.click('#micBtn'); await B.click('#micBtn');
  const connected = async (p) => duo(p, () => window.__duo.voice.state().peers.some((x) => x.state === 'connected'));
  ok(await until(async () => (await connected(A)) && (await connected(B)), 12000), 'voice connects peer to peer');
  await B.screenshot({ path: path.join(shots, 'room-phone.png') });
  await B.click('#micBtn');
  ok(await duo(B, () => window.__duo.voice.muted), 'mute works');
  await B.click('#avatars'); await sleep(300);
  await B.screenshot({ path: path.join(shots, 'people-sheet.png') });

  // Driver leaves: the other person takes over
  await ctxB.close();
  ok(await until(() => driving(A), 8000), 'when the driver leaves, the friend takes over');
  ok(await until(async () => (await duo(A, () => window.__duo.voice.state().peers.length)) === 0, 5000), 'voice peer dropped after leave');

  // Same-browser local mode
  const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const C1 = await ctxC.newPage(), C2 = await ctxC.newPage();
  await C1.goto(`${BASE}?fake=1&local=1`);
  await C1.screenshot({ path: path.join(shots, 'home-desktop.png') });
  await C1.fill('#nameInput', 'Tab one'); await C1.click('#goBtn'); await C1.waitForSelector('body.in-room');
  const code2 = new URL(C1.url()).searchParams.get('room');
  await C2.goto(`${BASE}?room=${code2}&fake=1&local=1`); await C2.fill('#nameInput', 'Tab two'); await C2.click('#joinBtnAlias');
  ok(await until(async () => (await vid(C2)) === (await vid(C1))), 'local tab mode syncs');
  await C1.keyboard.press('ArrowDown');
  ok(await until(async () => (await idx(C2)) === 1), 'local tab mode scroll syncs');
  await C1.screenshot({ path: path.join(shots, 'room-desktop.png') });
} catch (e) {
  console.log('FAIL exception:', e.message); failed++;
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
