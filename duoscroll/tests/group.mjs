// Group test: four separate phones through the dev relay, with ?fake=1 players.
// Covers groups, likes and combos, vibes, sharing reels, host handover, open parties and safety tools.
// Run: npm run test:group   (screenshots go to tests/shots/)
import { chromium } from 'playwright';
import sparticuz from '@sparticuz/chromium';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = process.env.PORT || 8791;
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
  // ---------- a group of four friends
  const [A, B, C, D] = await Promise.all(['A', 'B', 'C', 'D'].map(newPhone));
  const code = await host(A, 'Sankalp', false, ['cricket']);
  for (const [p, n, v] of [[B, 'Riya', ['food']], [C, 'Kabir', []], [D, 'Meera', []]]) await join(p, n, code, v);
  ok(await until(async () => (await S(D, (d) => d.S.members.length)) === 4 && (await S(A, (d) => d.S.members.length)) === 4), 'four people in one room');
  ok(await until(async () => { const r = await rid(A); return r && (await rid(B)) === r && (await rid(C)) === r && (await rid(D)) === r; }), 'all four on the same reel');
  await A.keyboard.press('ArrowDown');
  ok(await until(async () => { const r = await rid(A); return (await rid(C)) === r && (await rid(D)) === r; }), 'driver scroll moves the whole group');
  ok(await S(B, (d) => d.S.meta.host) === await S(A, (d) => d.me.id), 'everyone knows who the host is');

  // ---------- likes and combos
  await sleep(500);
  const reel = await rid(A);
  await B.evaluate(() => window.__duo.toggleLike(true));
  await C.evaluate(() => window.__duo.toggleLike(true));
  ok(await until(async () => (await S(A, (d) => (d.S.likes[d.stage.item.id] || []).length)) === 2), 'likes from two people reach the driver');
  ok(await until(() => A.evaluate(() => document.getElementById('combo').classList.contains('pop'))), 'combo banner shows on a double like');
  ok((await A.textContent('#likeBtn')).includes('2'), 'like button shows the count');
  await D.evaluate(() => window.__duo.toggleLike(true));
  await A.evaluate(() => window.__duo.toggleLike(true));
  ok(await until(() => S(A, (d) => !!d.S.queue[d.S.index].combo)), 'all four likes stamp a squad combo');
  ok(await until(async () => (await A.textContent('#combo')).toLowerCase().includes('squad')), 'squad combo banner');
  ok(await until(() => S(D, (d) => !!d.S.queue[d.S.index].combo)), 'combo reaches everyone through the driver');
  ok(await until(async () => (await A.$$('#likers .av')).length === 4), 'everyone sees whose hearts are on the reel');
  await A.screenshot({ path: path.join(shots, 'group-combo.png') });
  ok(reel === await rid(D), 'likes did not move anyone off the reel');
  ok(await A.isHidden('#battle') && !(await S(A, (d) => 'freeScores' in d)), 'no scoring or battle mode left');

  // ---------- vibes: the driver's taste picks the feed
  const tags = (p) => S(p, (d) => d.S.queue.slice(d.S.index + 1).filter((x) => !x.by).map((x) => x.tag));
  const cricket = ['cricket', 'sports'], food = ['food'];
  ok((await tags(A)).length > 0 && (await tags(A)).every((t) => cricket.includes(t)), 'host picked Cricket on the home screen, so the feed is cricket');
  ok(await until(async () => (await B.textContent('#modeChip')).includes('Cricket')), 'everyone sees the vibe that is playing');
  await A.evaluate(() => window.__duo.giveTo(window.__duo.S.members[1].id));
  ok(await until(() => S(B, (d) => d.isDriver())), 'host passes control to Riya');
  ok(await until(async () => { const t = await tags(B); return t.length > 0 && t.every((x) => food.includes(x)); }), 'Riya drives, so her Food vibe takes over the next reels');
  ok(await until(async () => (await D.textContent('#modeChip')).includes('Food')), 'the vibe chip follows the new driver');
  await B.click('#roomBtn');
  await B.click('#roomVibes [data-vibe="funny"]');
  ok(await until(async () => { const t = await tags(B); return t.some((x) => x === 'funny' || x === 'comedy'); }), 'the driver can add a vibe in the room');
  ok(await until(async () => (await C.textContent('#modeChip')).includes('Funny')), 'a vibe change reaches everyone');
  await B.screenshot({ path: path.join(shots, 'vibes-sheet.png') });
  await B.click('#sheet-room [data-close]');

  // ---------- sharing reels from your own apps
  await B.click('#addBtn'); await B.fill('#linkInput', 'https://www.tiktok.com/@a/video/7300000000000000001'); await B.press('#linkInput', 'Enter');
  ok(await until(async () => (await S(C, (d) => d.stage.item && d.stage.item.vid)) === '7300000000000000001'), 'the driver\'s share plays right away for everyone');
  await C.click('#addBtn'); await C.fill('#linkInput', 'https://youtube.com/shorts/aaaaaaaaaaa'); await C.press('#linkInput', 'Enter');
  ok(await until(() => S(B, (d) => d.S.queue[d.S.index + 1] && d.S.queue[d.S.index + 1].vid === 'aaaaaaaaaaa')), 'a friend\'s share is up next');
  await until(() => B.evaluate(() => !document.getElementById('stage').classList.contains('moving')));
  await B.evaluate(() => window.__duo.go(1));
  ok(await until(async () => (await D.textContent('#meta')).includes('Shared by Kabir')), 'everyone sees who shared it');
  await D.screenshot({ path: path.join(shots, 'shared-by.png') });
  // A share from another app lands through Android's share sheet as ?sharedtext=
  const E = await newPhone('E');
  await E.goto(`${BASE}?${Q}&sharedtext=${encodeURIComponent('Look at this https://youtube.com/shorts/ccccccccccc')}`);
  await E.fill('#nameInput', 'Meera2'); await E.fill('#codeInput', code); await E.click('#joinBtn');
  await E.waitForSelector('body.in-room');
  ok(await until(() => E.isVisible('#sheet-add')) && (await E.inputValue('#linkInput')).includes('ccccccccccc'), 'a reel shared from another app opens ready to send');
  await E.press('#linkInput', 'Enter');
  ok(await until(() => S(B, (d) => d.S.queue.some((x) => x.vid === 'ccccccccccc'))), 'and it joins the room\'s queue');
  await E.close();

  // ---------- the host leaves: someone else takes over
  const bOrC = await S(B, (d) => d.S.members.map((m) => m.id));
  await A.close();
  ok(await until(async () => (await S(B, (d) => d.S.meta.host)) === bOrC[1]), 'next person becomes host when the host leaves');
  ok(await until(async () => (await S(C, (d) => d.S.driver)) && (await S(C, (d) => d.S.members.length)) === 3), 'room keeps going with three');
  for (const p of [B, C, D]) await p.close();

  // ---------- open parties
  const [H, V, X, Y] = await Promise.all(['H', 'V', 'X', 'Y'].map(newPhone));
  await V.goto(`${BASE}?${Q}`);
  const party = await host(H, 'Sankalp', true);
  ok(await S(H, (d) => d.S.meta.open && !d.S.meta.voice), 'open party starts with voice off');
  ok(await until(() => V.isVisible(`[data-room="${party}"]`), 8000), 'open party shows on the home screen');
  await V.screenshot({ path: path.join(shots, 'lobby.png') });
  await V.fill('#nameInput', 'Stranger');
  await V.click(`[data-room="${party}"]`);
  await V.waitForSelector('body.in-room');
  ok(await until(async () => (await S(H, (d) => d.S.members.length)) === 2), 'a stranger joins from the list');
  ok(await until(() => H.evaluate(() => document.querySelector('#lobbyList') && true)), 'lobby still fine');
  ok(await until(async () => (await V.textContent('#micLabel')).includes('off')), 'voice is off for strangers');
  ok(await V.isDisabled('#micBtn'), 'stranger cannot turn voice on');
  await V.evaluate(() => window.__duo.sendChat('free stuff at https://scam.example.com/x'));
  ok(await until(async () => (await H.evaluate(() => window.__duo.S.chat.map((m) => m.text).join(' '))).includes('[link hidden]')), 'links are hidden in open-party chat');
  await V.evaluate(() => window.__duo.sendChat('second message right away'));
  ok(!(await H.evaluate(() => window.__duo.S.chat.map((m) => m.text).join(' '))).includes('second message'), 'slow mode blocks rapid messages');
  ok(await until(async () => (await S(H, (d) => d.S.members.length)) === 2), 'lobby count updates');

  // Mute and report
  const vId = await S(V, (d) => d.me.id);
  await join(X, 'Friend', party);
  await join(Y, 'Other', party);
  ok(await until(async () => (await S(H, (d) => d.S.members.length)) === 4), 'four in the open party');
  await X.evaluate((id) => window.__duo.moderate('mute', id), vId);
  await sleep(2100);
  await V.evaluate(() => window.__duo.sendChat('hello?'));
  ok(!(await X.evaluate(() => window.__duo.S.chat.some((m) => m.text === 'hello?'))), 'muted person\u2019s chat is hidden for me');
  ok(await H.evaluate(() => window.__duo.S.chat.some((m) => m.text === 'hello?')), 'others still see it');
  await X.evaluate((id) => window.__duo.moderate('report', id), vId);
  ok(await until(async () => (await H.textContent('#toasts')).includes('reported')), 'host gets the report');
  await Y.evaluate((id) => window.__duo.moderate('report', id), vId);
  ok(await until(async () => !(await V.evaluate(() => document.body.classList.contains('in-room')))), 'two reports remove the person');
  ok((await V.textContent('#homeErr')).includes('removed'), 'removed person is told why');
  await V.click('#joinBtnAlias').catch(() => {});
  await V.goto(`${BASE}?room=${party}&${Q}`); await V.click('#joinBtnAlias');
  ok(!(await V.evaluate(() => document.body.classList.contains('in-room'))), 'removed person cannot rejoin from the same phone');
  ok(await until(async () => (await S(H, (d) => d.S.members.length)) === 3), 'room is back to three');

  // Kick by the host
  const yId = await S(Y, (d) => d.me.id);
  await H.click('#avatars');
  await H.screenshot({ path: path.join(shots, 'people-moderation.png') });
  await H.click(`.act[data-act="kick"][data-id="${yId}"]`);
  ok(await until(async () => !(await Y.evaluate(() => document.body.classList.contains('in-room')))), 'host can remove someone');
  // Host turns voice on for everyone
  await H.keyboard.press('Escape'); await H.click('#scrim').catch(() => {});
  await H.evaluate(() => window.__duo.setMeta({ voice: true }));
  ok(await until(async () => !(await X.isDisabled('#micBtn'))), 'host can allow voice');
  await H.close();
  ok(await until(async () => (await S(X, (d) => d.isHost()))), 'the friend left inside takes over as host');
  ok(await until(async () => (await V.evaluate(() => document.querySelectorAll('#lobbyList li').length)) === 1, 8000), 'party stays listed under the new host');
  await X.close();
  ok(await until(async () => (await V.evaluate(() => document.querySelectorAll('#lobbyList li').length)) === 0, 8000), 'party leaves the list when everyone is gone');
} catch (e) {
  console.log('FAIL exception:', e.message); failed++;
} finally {
  await browser.close();
  server.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nALL PASSED');
process.exit(failed ? 1 : 0);
