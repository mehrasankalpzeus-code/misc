// Live screen test: a fake streamer (same messages as the Android app) and browser viewers, through the dev relay.
// Covers watching, sound, reactions and chat reaching the streamer, viewer voice back, the stream ending, and the app bridge.
// Run: npm run test:live   (screenshots go to tests/shots/)
import { chromium } from 'playwright';
import sparticuz from '@sparticuz/chromium';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = process.env.PORT || 8793;
const BASE = `http://localhost:${PORT}/`;
const RELAY = `ws://localhost:${PORT}/relay`;
const Q = `fake=1&relay=${RELAY}`;
const shots = path.join(root, 'tests', 'shots');
mkdirSync(shots, { recursive: true });

let failed = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { try { if (await fn()) return true; } catch {} await sleep(100); } return false; }

const server = spawn(process.execPath, [path.join(root, 'server', 'relay.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res) => server.stdout.on('data', (d) => String(d).includes('DuoScroll dev server') && res()));

const browser = await chromium.launch({
  executablePath: await sparticuz.executablePath(), headless: true,
  args: ['--no-sandbox', '--no-zygote', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['microphone'] };
async function newPhone(n) {
  const ctx = await browser.newContext(phone);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log(`pageerror ${n}:`, e.message); failed++; });
  return p;
}
const ev = (p, fn, arg) => p.evaluate(fn, arg);
const S = (p, f) => p.evaluate(`(${f})(window.__duo)`);
const rid = (p) => S(p, (d) => d.stage.item && d.stage.item.id);

async function host(p, name, open, vibes = []) {
  await p.goto(`${BASE}?${Q}`);
  await p.fill('#nameInput', name);
  for (const v of vibes) await p.click(`#homeVibes [data-vibe="${v}"]`);
  if (open) await p.click('[data-kind="open"]');
  await p.click('#goBtn');
  await p.waitForSelector('body.in-room');
  return new URL(p.url()).searchParams.get('room');
}
async function join(p, name, code, vibes = []) {
  await p.goto(`${BASE}?room=${code}&${Q}`);
  await p.fill('#nameInput', name);
  for (const v of vibes) await p.click(`#homeVibes [data-vibe="${v}"]`);
  await p.click('#joinBtnAlias');
  await p.waitForSelector('body.in-room');
}

try {
  const [A, B] = await Promise.all(['A', 'B'].map(newPhone));
  const code = await host(A, 'Sankalp', false);
  await join(B, 'Riya', code);
  const F = await (await browser.newContext({ permissions: ['microphone'] })).newPage();
  F.on('pageerror', (e) => { console.log('pageerror streamer:', e.message); failed++; });
  await F.goto(`${BASE}dev/fake-live.html?room=${code}&id=kabir1&name=Kabir&relay=${RELAY}`);
  ok(await until(() => F.evaluate(() => window.__fake && window.__fake.joined)), 'streamer joins the room signalling');

  // ---------- watching
  ok(await until(() => A.evaluate(() => document.body.classList.contains('live-on')), 8000), 'room switches to the live screen');
  ok(await until(async () => (await A.textContent('#liveChip')).includes('Kabir'), 4000), 'live chip names who is streaming');
  ok(await until(() => S(A, (d) => d.live.state === 'watching'), 15000), 'viewer connects to the stream');
  ok(await until(() => A.evaluate(() => { const v = document.getElementById('liveVideo'); return v.videoWidth > 0 && v.srcObject && v.srcObject.getAudioTracks().length === 1; }), 8000), 'viewer gets the picture and the sound');
  ok(await until(() => S(B, (d) => d.live.state === 'watching'), 15000), 'a second friend watches too');
  ok(await until(() => F.evaluate(() => window.__fake.viewers === 2), 8000), 'streamer counts two people watching');
  ok(await until(async () => (await A.textContent('#liveChip')).includes('2 watching'), 6000), 'viewers see how many are watching');
  ok(await A.isVisible('#liveSound'), 'sound starts muted with a tap-for-sound chip');
  await A.click('#liveSound');
  ok(await A.evaluate(() => !document.getElementById('liveVideo').muted) && await A.isHidden('#liveSound'), 'tap turns the sound on');
  ok(await A.evaluate(() => { const s = window.__duo.stage; return !s.playing; }), 'the room reel pauses under the live screen');
  await A.screenshot({ path: path.join(shots, 'live-watch.png') });

  // ---------- reactions, chat and voice reach the streamer
  await A.click('#reactBtn'); await A.click('#reactRow button:nth-child(3)');
  ok(await until(() => F.evaluate(() => window.__fake.reacts.includes('💀'))), 'a reaction reaches the streamer bubble');
  const tb = await (await A.$('#touch')).boundingBox();
  await A.mouse.click(tb.x + tb.width / 2, tb.y + tb.height / 2); await sleep(80); await A.mouse.click(tb.x + tb.width / 2, tb.y + tb.height / 2);
  ok(await until(() => F.evaluate(() => window.__fake.reacts.includes('❤️'))), 'double tap on the live screen sends a heart');
  await B.evaluate(() => window.__duo.sendChat('this reel lmao'));
  ok(await until(() => F.evaluate(() => window.__fake.chats.includes('this reel lmao'))), 'chat reaches the streamer bubble');
  ok(await F.evaluate(() => window.__fake.gotMic >= 2), 'each viewer has a voice line back to the streamer');
  await B.click('#micBtn');
  ok(await until(() => S(B, (d) => d.voice.on)), 'viewer turns voice on while watching');

  // ---------- the stream ends
  await F.evaluate(() => window.__fake.stop());
  ok(await until(async () => !(await A.evaluate(() => document.body.classList.contains('live-on'))), 6000), 'room goes back to reels when the stream stops');
  ok(await until(() => S(A, (d) => d.stage.playing), 6000), 'the room reel plays again');

  // ---------- going live without the app
  await A.click('#goLiveBtn');
  ok(await A.isVisible('#sheet-live'), 'Go live explains the Android app on a normal browser');
  ok((await A.getAttribute('#apkLink', 'href')).endsWith('duoscroll-live.apk'), 'sheet links the app download');
  ok((await A.getAttribute('#appLink', 'href')) === 'duoscroll://join?room=' + code, 'sheet opens this room in the app');
  await A.screenshot({ path: path.join(shots, 'live-sheet.png') });

  // ---------- inside the Android app (bridge stubbed)
  const ctx = await browser.newContext(phone);
  await ctx.addInitScript(() => { window.__calls = []; window.DuoNative = { goLive: (j) => window.__calls.push(['goLive', j]), stopLive: () => window.__calls.push(['stop']), openApp: (a) => window.__calls.push(['open', a]), setMic: (on) => window.__calls.push(['mic', on]) }; });
  const N = await ctx.newPage();
  N.on('pageerror', (e) => { console.log('pageerror app:', e.message); failed++; });
  await N.goto(`${BASE}?room=${code}&native=1&${Q}`);
  await N.fill('#nameInput', 'Meera'); await N.click('#joinBtnAlias'); await N.waitForSelector('body.in-room');
  await N.click('#goLiveBtn');
  const call = await N.evaluate(() => window.__calls[0]);
  ok(call && call[0] === 'goLive' && JSON.parse(call[1]).room === code && JSON.parse(call[1]).name === 'Meera', 'in the app, Go live starts the screen share with the room and name');
  await N.evaluate(() => window.__duoNative.onLive(true, 2));
  ok(await N.isVisible('#liveMine') && (await N.textContent('#liveMineN')).includes('2 friends'), 'streamer sees a You are live card with the count');
  await N.screenshot({ path: path.join(shots, 'live-mine.png') });
  await N.click('#openIg'); await N.click('#talkLive'); await N.click('#stopLive');
  const calls = await N.evaluate(() => window.__calls.map((c) => c[0] + (c[1] === undefined ? '' : ':' + c[1])));
  ok(calls.includes('open:instagram') && calls.includes('mic:true') && calls.includes('stop'), 'card buttons open Instagram, talk and stop');
  await N.evaluate(() => window.__duoNative.onLive(false, 0));
  ok(await N.isHidden('#liveMine'), 'card goes away when the stream stops');

  // ---------- pass the remote
  const F2 = await (await browser.newContext({ permissions: ['microphone'] })).newPage();
  F2.on('pageerror', (e) => { console.log('pageerror streamer 2:', e.message); failed++; });
  await F2.goto(`${BASE}dev/fake-live.html?room=${code}&id=kabir2&name=Kabir&relay=${RELAY}`);
  ok(await until(() => N.evaluate(() => document.body.classList.contains('live-on')), 10000), 'app user sees Kabir live again');
  ok(await until(() => N.isVisible('#liveTurn'), 4000), 'friends watching see a My turn button');
  await N.click('#liveTurn');
  ok(await until(() => F2.evaluate(() => window.__fake.asks.some((a) => a.name === 'Meera'))), 'My turn asks the person who is live for the remote');
  ok(await until(async () => (await N.textContent('#liveTurn')).includes('Asked'), 3000), 'the button shows the ask was sent');
  if (await A.isVisible('#sheet-live')) await A.click('#sheet-live [data-close]');
  await A.click('#liveTurn');
  ok(await until(() => A.isVisible('#sheet-live'), 3000), 'in a normal browser, My turn explains the Android app');
  await A.click('#sheet-live [data-close]');
  const nid = await N.evaluate(() => window.__duo.me.id);
  await F2.evaluate((to) => window.__fake.pass(to), nid);
  ok(await until(() => N.isVisible('#sheet-turn'), 5000), 'the friend gets a Your turn sheet');
  ok((await N.textContent('#turnFrom')).includes('Kabir passed you the remote'), 'the sheet says who passed it');
  ok(await until(async () => (await A.textContent('#toasts')).includes('passed the remote to Meera'), 5000), 'everyone sees who has the remote now');
  await N.screenshot({ path: path.join(shots, 'live-turn.png') });
  await N.evaluate(() => { window.__calls = []; });
  await N.click('#turnGo');
  const tcall = await N.evaluate(() => window.__calls[0]);
  ok(tcall && tcall[0] === 'goLive' && JSON.parse(tcall[1]).room === code, 'Go live on the sheet starts their screen share');
  ok(await until(async () => !(await A.evaluate(() => document.body.classList.contains('live-on'))), 6000), 'the old stream ends after passing');

  // the person who is live sees asks on their card and can pass from the room too
  await N.evaluate(() => window.__duoNative.onLive(true, 1));
  const aid = await A.evaluate(() => window.__duo.me.id);
  await A.evaluate((to) => window.__duo.T.send({ k: 'remote', ask: 1, from: window.__duo.me.id, name: 'Sankalp', to }), nid);
  ok(await until(() => N.isVisible('#liveAsks .lm-ask'), 4000) && (await N.textContent('#liveAsks')).includes('Sankalp wants the remote'), 'a friend’s ask shows on the You are live card');
  await N.screenshot({ path: path.join(shots, 'live-ask.png') });
  await N.evaluate(() => { window.__calls = []; });
  await N.click('#liveAsks [data-pass]');
  ok(await N.evaluate(() => window.__calls.some((c) => c[0] === 'stop')), 'Pass stops this phone’s stream');
  ok(await until(() => A.evaluate(() => window.__duo.live && window.__duo.S.live.turn && true), 4000), 'and hands the turn to that friend');
  await N.evaluate(() => window.__duoNative.onLive(false, 0));

  await N.click('#avatars'); await N.click('#leaveRoom');
  await N.waitForURL(/native=1/);
  ok(new URL(N.url()).searchParams.get('native') === '1', 'leaving a room keeps app mode');
} catch (e) {
  console.log('FAIL exception:', e.message); failed++;
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
