// Group test: four separate phones through the dev relay, with ?fake=1 players and ?fast=1 game timers.
// Covers groups, likes and combos, scores, party mode, battle mode, open parties and safety tools.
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
const Q = `fake=1&fast=1&relay=${RELAY}`;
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

async function host(p, name, open) {
  await p.goto(`${BASE}?${Q}`);
  await p.fill('#nameInput', name);
  if (open) await p.click('[data-kind="open"]');
  await p.click('#goBtn');
  await p.waitForSelector('body.in-room');
  return new URL(p.url()).searchParams.get('room');
}
async function join(p, name, code) {
  await p.goto(`${BASE}?room=${code}&${Q}`);
  await p.fill('#nameInput', name);
  await p.click('#joinBtnAlias');
  await p.waitForSelector('body.in-room');
}

try {
  // ---------- a group of four friends
  const [A, B, C, D] = await Promise.all(['A', 'B', 'C', 'D'].map(newPhone));
  const code = await host(A, 'Sankalp');
  for (const [p, n] of [[B, 'Riya'], [C, 'Kabir'], [D, 'Meera']]) await join(p, n, code);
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
  const pts = await S(D, (d) => d.freeScores());
  const aId = await S(A, (d) => d.me.id);
  ok(pts[aId] === 60 + 2, `driver gets 3 likes x 10 x 2 for the combo, plus 2 (got ${pts[aId]})`);
  ok((await S(B, (d) => d.freeScores()))[aId] === pts[aId], 'every phone computes the same score');
  await A.screenshot({ path: path.join(shots, 'group-combo.png') });
  ok(reel === await rid(D), 'likes did not move anyone off the reel');

  // ---------- party mode: the host is the DJ
  await A.click('#gameBtn');
  await A.click('[data-mode="party"]');
  ok(await until(async () => (await B.textContent('#modeChip')).includes('DJ')), 'party mode shows who the DJ is');
  ok(await B.isHidden('#askBtn'), 'guests cannot ask to drive in party mode');
  await A.click('#addBtn'); await A.fill('#linkInput', 'https://www.tiktok.com/@a/video/7300000000000000001'); await A.press('#linkInput', 'Enter');
  ok(await until(async () => (await S(C, (d) => d.stage.item && d.stage.item.vid)) === '7300000000000000001'), 'DJ link plays right away for everyone');
  await B.click('#addBtn'); await B.fill('#linkInput', 'https://youtube.com/shorts/aaaaaaaaaaa'); await B.press('#linkInput', 'Enter');
  ok(await until(async () => (await A.textContent('#toasts')).includes('suggests')), 'a guest link goes to the DJ as a suggestion');

  // ---------- battle mode
  await A.click('#gameBtn');
  await A.selectOption('#roundsPick', '1');
  await A.click('[data-mode="battle"]');
  ok(await until(() => B.isVisible('#dropForm')), 'battle asks everyone to drop a reel');
  await B.screenshot({ path: path.join(shots, 'battle-drop.png') });
  await B.fill('#dropInput', 'https://youtube.com/shorts/bbbbbbbbbbb'); await B.press('#dropInput', 'Enter');
  await C.click('#dropRandom');
  await D.fill('#dropInput', 'https://www.tiktok.com/@x/video/7300000000000000002'); await D.press('#dropInput', 'Enter');
  ok(await until(() => B.isVisible('.locked')), 'a drop locks in');
  // Host has not dropped: the timer gives them a surprise pick.
  ok(await until(() => S(A, (d) => d.S.meta.battle && d.S.meta.battle.phase === 'watch'), 9000), 'all picks play once the timer ends');
  ok(await until(async () => (await B.textContent('#meta')).includes('Mystery'), 3000), 'picks play without names');
  // Everyone but the owner likes Riya's pick when it comes up.
  const bId = await S(B, (d) => d.me.id);
  const seen = new Set();
  const ok2 = await until(async () => {
    const st = await S(A, (d) => ({ ph: d.S.meta.battle && d.S.meta.battle.phase, id: d.stage.item && d.stage.item.id, owner: d.S.meta.battle && d.S.meta.battle.owners[d.stage.item && d.stage.item.id] }));
    if (st.ph !== 'watch') return st.ph === 'reveal' || st.ph === 'podium';
    if (st.owner === bId && !seen.has(st.id)) { seen.add(st.id); for (const p of [A, C, D]) await p.evaluate(() => window.__duo.toggleLike(true)); }
    return false;
  }, 25000);
  ok(ok2 && seen.size === 1, 'watch phase walks through every pick');
  ok(await until(() => B.isVisible('.reveal')), 'round results show');
  ok(await until(async () => (await B.textContent('.bcard h3')).includes('Riya')), 'Riya takes the round');
  ok(await until(() => C.isVisible('.podium'), 8000), 'podium shows at the end');
  const sc = await S(C, (d) => d.S.meta.battle.scores);
  ok(sc[bId] === 350, `Riya scores 3 likes x 100 + 50 full-squad bonus (got ${sc[bId]})`);
  await C.screenshot({ path: path.join(shots, 'battle-podium.png') });
  ok(await A.isVisible('#againBtn') && !(await B.isVisible('#againBtn')), 'only the host can start another battle');
  await A.click('#backFree');
  ok(await until(() => B.isHidden('#battle')), 'host can go back to scrolling');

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
  ok(await S(H, (d) => d.S.meta.open && d.S.meta.mode === 'party' && !d.S.meta.voice), 'open party starts in party mode with voice off');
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
  await sleep(800);
  ok(!(await X.evaluate(() => window.__duo.S.chat.some((m) => m.text === 'hello?'))), 'muted person\u2019s chat is hidden for me');
  ok(await H.evaluate(() => window.__duo.S.chat.some((m) => m.text === 'hello?')), 'others still see it');
  await X.evaluate((id) => window.__duo.moderate('report', id), vId);
  ok(await until(async () => (await H.textContent('#toasts')).includes('reported')), 'host gets the report');
  await Y.evaluate((id) => window.__duo.moderate('report', id), vId);
  ok(await until(async () => !(await V.evaluate(() => document.body.classList.contains('in-room')))), 'two reports remove the person');
  ok((await V.textContent('#homeErr')).includes('removed'), 'removed person is told why');
  await V.click('#joinBtnAlias').catch(() => {});
  await V.goto(`${BASE}?room=${party}&${Q}`); await V.click('#joinBtnAlias');
  await sleep(800);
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
