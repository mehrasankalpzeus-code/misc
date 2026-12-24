import { openTransport } from './transport.js';
import { createStage, parseLink, poster, sourceLink, esc } from './players.js';
import { createVoice } from './voice.js';
import { SEED } from './seed.js';

const q = new URLSearchParams(location.search);
const FAKE = q.get('fake') === '1';
const LAT = 0.35;          // seconds added for network delay when following
const DRIFT = 1.4;         // seek a follower when it is this far off
const $ = (id) => document.getElementById(id);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

const rid = () => Math.random().toString(36).slice(2, 10);
const me = { id: Date.now().toString(36) + rid().slice(0, 4), name: '', joinedAt: Date.now() };
const S = { room: '', epoch: 0, driver: '', queue: [], index: 0, playing: true, members: [], chat: [], unread: 0, sheet: '', blocked: false, voice: { on: false, muted: false, others: [] }, inVoice: new Set() };
let T = null, stage = null, voice = null, tickTimer = null, gotState = false, handoff = null, lastSeek = 0;

const isDriver = () => S.driver === me.id;
const nameOf = (id) => (S.members.find((m) => m.id === id) || {}).name || 'Someone';
const cur = () => S.queue[S.index];
const send = (m) => T && T.send(m);

// ---------- feed helpers
function shuffled(list) {
  const a = list.map((x) => ({ ...x, id: rid() }));
  for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function topUp() { if (S.queue.length - S.index < 5) S.queue.push(...shuffled(SEED)); }

// ---------- outgoing state (driver only)
function snap() { const t = stage.time(); return { epoch: S.epoch, driver: S.driver, index: S.index, playing: S.playing, t: t == null ? 0 : t, vid: cur() && cur().vid }; }
function sendState() { if (isDriver()) send({ k: 'state', ...snap(), queue: S.queue }); }
function sendTick() { if (isDriver()) send({ k: 'tick', ...snap() }); }
function startTicks() { clearInterval(tickTimer); tickTimer = setInterval(() => { if (isDriver()) sendTick(); }, 1500); }

// ---------- accepting state
function accepts(st) {
  if (st.epoch > S.epoch) return true;
  if (st.epoch < S.epoch) return false;
  if (st.driver === S.driver) return !isDriver();
  return st.driver < S.driver; // two drivers in one epoch: the smaller id wins
}

function apply(st) {
  if (!accepts(st)) return;
  if (st.queue) S.queue = st.queue;
  if (!S.queue.length) return;
  const wasDriver = isDriver();
  S.epoch = st.epoch; S.driver = st.driver;
  gotState = true;
  const item = S.queue[st.index];
  if (!item) { send({ k: 'hello', from: me.id }); return; }
  const want = st.t + (st.playing ? LAT : 0);
  if (st.index !== S.index || !stage.item || stage.item.vid !== item.vid) {
    const dir = st.index > S.index ? 1 : st.index < S.index ? -1 : 0;
    S.index = st.index; S.playing = st.playing;
    slideTo(dir, () => stage.load(item, { t: want, playing: st.playing }));
  } else {
    S.playing = st.playing;
    if (st.playing && !stage.playing) stage.play();
    if (!st.playing && stage.playing) stage.pause();
    const now = stage.time();
    if (stage.controllable && !stage.buffering && now != null && Date.now() - lastSeek > 3000 && Math.abs(now - want) > DRIFT) { lastSeek = Date.now(); stage.seek(want + 0.3); }
  }
  if (!wasDriver && isDriver()) { toast('You\u2019re driving now'); S.epoch += 1; sendState(); }
  if (st.epoch !== undefined && handoff && (st.driver !== me.id)) { clearInterval(handoff); handoff = null; }
  render();
}

// ---------- driver actions
function go(delta) {
  if (!isDriver()) return nudge();
  if (sliding) return;
  const next = Math.max(0, S.index + delta);
  if (next === S.index) return;
  S.index = next; S.playing = true;
  const grew = S.queue.length; topUp();
  slideTo(delta, () => stage.load(cur(), { t: 0, playing: true }));
  S.queue.length !== grew ? sendState() : send({ k: 'tick', epoch: S.epoch, driver: S.driver, index: S.index, playing: true, t: 0, vid: cur().vid });
  render();
}
function togglePlay() {
  if (!isDriver()) return nudge();
  S.playing = !S.playing;
  S.playing ? stage.play() : stage.pause();
  sendTick(); render();
}
function giveTo(id) {
  if (!isDriver() || id === me.id) return;
  S.driver = id; S.epoch += 1;
  send({ k: 'state', ...snap(), queue: S.queue });
  // Keep resending until the new driver answers, so a lost message can't leave the room driverless.
  const ep = S.epoch; let n = 0; clearInterval(handoff);
  handoff = setInterval(() => { if (S.epoch !== ep || S.driver !== id || ++n > 8) return clearInterval(handoff); send({ k: 'state', ...snap(), queue: S.queue }); }, 1000);
  toast(nameOf(id) + ' is driving now');
  closeSheet(); render();
}
function becomeDriver(seedIfEmpty) {
  if (seedIfEmpty && !S.queue.length) { S.queue = shuffled(SEED); S.index = 0; }
  S.driver = me.id; S.epoch += 1; gotState = true;
  if (!stage.item && cur()) { slides(); stage.load(cur(), { t: 0, playing: S.playing }); }
  sendState(); render();
}
function addItem(item, from) {
  const it = { ...item, id: rid(), by: from };
  S.queue.splice(S.index + 1, 0, it);
  sendState();
  toast((from === me.id ? 'You' : nameOf(from)) + ' added a reel. It\u2019s up next');
  render();
}

// ---------- incoming
function onMsg(m) {
  if (!m || !m.k) return;
  switch (m.k) {
    case 'hello': if (isDriver()) sendState(); break;
    case 'rejoined': if (isDriver()) sendState(); else send({ k: 'hello', from: me.id }); break;
    case 'state': case 'tick': apply(m); break;
    case 'add': if (isDriver()) addItem(m.item, m.from); break;
    case 'ask': if (isDriver()) askToast(m.from); break;
    case 'chat': pushChat(m); break;
    case 'react': burst(m.e); break;
    case 'rtc': case 'voice':
      if (m.k === 'voice') { m.on ? S.inVoice.add(m.from) : S.inVoice.delete(m.from); renderMembers(); }
      voice.handle(m).catch((e) => console.warn('voice', e)); break;
  }
}

function onPresence(list) {
  const prevMembers = S.members;
  const before = new Set(prevMembers.map((m) => m.id));
  S.members = list.slice().sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1));
  const ids = S.members.map((m) => m.id);
  for (const m of S.members) if (!before.has(m.id) && m.id !== me.id && before.size) toast(m.name + ' joined');
  for (const old of prevMembers) if (!ids.includes(old.id) && old.id !== me.id) { toast(old.name + ' left'); S.inVoice.delete(old.id); }
  voice && voice.prune(ids);
  // Driver left: the longest-present member who has the feed takes over.
  if (gotState && S.driver && !ids.includes(S.driver)) {
    const next = S.members.find((m) => m.id !== S.driver);
    if (next && next.id === me.id) { becomeDriver(false); toast('Driver left, so you\u2019re driving'); }
  }
  if (isDriver() && S.members.some((m) => !before.has(m.id) && m.id !== me.id)) sendState();
  renderMembers(); render();
}

// ---------- chat + reactions
function pushChat(m) {
  S.chat.push(m); if (S.chat.length > 150) S.chat.shift();
  if (S.sheet !== 'chat' && m.from !== me.id) { S.unread++; floatMsg(m); }
  renderChat(); render();
}
function sendChat(text) {
  text = text.trim().slice(0, 500);
  if (!text) return;
  const m = { k: 'chat', id: rid(), from: me.id, name: me.name, text, at: Date.now() };
  send(m); pushChat(m);
}
function react(e) { send({ k: 'react', e, from: me.id }); burst(e); }

// ---------- rendering
const ICON = {
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M3 3l18 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  share: '<path d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  wheel: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 14.5V21M9.6 11 3.3 9.3M14.4 11l6.3-1.7"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>', send: '<path d="M4 12l16-8-6 16-3-7z"/>', sound: '<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/>',
};
const ic = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
const SRC = { yt: 'YouTube', tt: 'TikTok', ig: 'Instagram', fake: 'Test' };
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

function render() {
  if (!stage) return;
  const it = cur();
  const drv = isDriver();
  document.body.classList.toggle('driving', drv);
  $('driverChip').innerHTML = `${ic('wheel')}<span>${drv ? 'You\u2019re driving' : esc(nameOf(S.driver)) + ' is driving'}</span>`;
  $('askBtn').hidden = drv || !S.driver;
  $('navBtns').hidden = !drv;
  if (it) {
    $('title').textContent = it.title || (SRC[it.src] + ' reel');
    $('meta').innerHTML = `<span class="src src-${it.src}">${SRC[it.src]}</span>${it.author ? '<span>' + esc(it.author) + '</span>' : ''}${it.by ? '<span>added by ' + esc(it.by === me.id ? 'you' : nameOf(it.by)) + '</span>' : ''}`;
    $('igNote').hidden = it.src !== 'ig';
    document.body.classList.toggle('ig', it.src === 'ig');
    $('openLink').href = sourceLink(it);
  }
  $('playBtn').innerHTML = ic(S.playing ? 'pause' : 'play');
  $('playBtn').setAttribute('aria-label', S.playing ? 'Pause for everyone' : 'Play for everyone');
  $('chatBadge').textContent = S.unread > 9 ? '9+' : S.unread;
  $('chatBadge').hidden = !S.unread;
  $('micBtn').innerHTML = ic(S.voice.on && !S.voice.muted ? 'mic' : 'micOff');
  $('micBtn').classList.toggle('live', S.voice.on && !S.voice.muted);
  $('micBtn').classList.toggle('muted', S.voice.on && S.voice.muted);
  $('micLabel').textContent = !S.voice.on ? 'Voice' : S.voice.muted ? 'Muted' : 'Live';
  $('leaveVoice').hidden = !S.voice.on;
  $('soundChip').hidden = !S.blocked;
  $('bg').style.backgroundImage = it && poster(it) ? `url("${poster(it)}")` : '';
  $('roomCode').textContent = S.room;
}

function renderMembers() {
  const ms = S.members;
  $('avatars').innerHTML = ms.slice(0, 5).map((m) => `<span class="av${m.id === S.driver ? ' drv' : ''}${S.inVoice.has(m.id) || (m.id === me.id && S.voice.on) ? ' vc' : ''}" style="--h:${hue(m.id)}" title="${esc(m.name)}">${esc((m.name || '?').slice(0, 1).toUpperCase())}</span>`).join('') + (ms.length > 5 ? `<span class="av more">+${ms.length - 5}</span>` : '');
  $('memberList').innerHTML = ms.map((m) => `<li><span class="av" style="--h:${hue(m.id)}">${esc((m.name || '?').slice(0, 1).toUpperCase())}</span><span class="nm">${esc(m.name)}${m.id === me.id ? ' (you)' : ''}</span>${m.id === S.driver ? '<span class="tag">Driving</span>' : isDriver() ? `<button class="give" data-id="${esc(m.id)}">Pass control</button>` : ''}</li>`).join('');
  $('soloNote').hidden = ms.length > 1;
}

function renderChat() {
  $('chatLog').innerHTML = S.chat.map((m) => `<li class="${m.from === me.id ? 'mine' : ''}"><b style="--h:${hue(m.from)}">${esc(m.from === me.id ? 'You' : m.name)}</b><span>${esc(m.text)}</span></li>`).join('') || '<li class="empty">Say something about this reel.</li>';
  $('chatLog').scrollTop = 1e6;
}

function slides() {
  const at = (i) => S.queue[i];
  const card = (it) => it ? `<div class="slide" style="background-image:url('${esc(poster(it))}')"><span class="src src-${it.src}">${SRC[it.src]}</span></div>` : '<div class="slide end"></div>';
  $('track').innerHTML = card(at(S.index - 1)) + card(at(S.index)) + card(at(S.index + 1));
}

let sliding = false;
function slideTo(dir, then) {
  const tr = $('track'), st = $('stage');
  if (!dir || matchMedia('(prefers-reduced-motion: reduce)').matches) { slides(); then(); return; }
  sliding = true;
  st.classList.add('moving');
  [[tr, 3], [st, 1]].forEach(([n, k]) => { n.style.transition = 'transform .32s cubic-bezier(.2,.8,.2,1)'; n.style.transform = `translateY(${(-dir * 100) / k}%)`; });
  setTimeout(() => {
    [tr, st].forEach((n) => { n.style.transition = 'none'; n.style.transform = ''; });
    slides(); st.classList.remove('moving'); sliding = false; then();
  }, 330);
}

// ---------- little UI pieces
function toast(text, actions) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span>${esc(text)}</span>`;
  (actions || []).forEach(([label, fn]) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { fn(); el.remove(); }; el.appendChild(b); });
  $('toasts').appendChild(el);
  while ($('toasts').children.length > 2) $('toasts').firstChild.remove();
  setTimeout(() => el.classList.add('out'), actions ? 9000 : 2600);
  setTimeout(() => el.remove(), actions ? 9500 : 3100);
}
function askToast(from) { toast(nameOf(from) + ' wants to drive', [['Give control', () => giveTo(from)]]); }
let nudged = 0;
function nudge() { if (Date.now() - nudged < 1500) return; nudged = Date.now(); toast(nameOf(S.driver) + ' is driving. Tap \u201cAsk to drive\u201d to take over'); }
function floatMsg(m) {
  const el = document.createElement('div');
  el.className = 'float-msg';
  el.innerHTML = `<b style="--h:${hue(m.from)}">${esc(m.name)}</b> ${esc(m.text)}`;
  $('floats').appendChild(el);
  while ($('floats').children.length > 3) $('floats').firstChild.remove();
  setTimeout(() => el.classList.add('out'), 5000); setTimeout(() => el.remove(), 5600);
}
function burst(e) {
  for (let i = 0; i < 6; i++) {
    const el = document.createElement('span');
    el.className = 'burst'; el.textContent = e;
    el.style.left = 60 + Math.random() * 30 + '%';
    el.style.setProperty('--dx', (Math.random() * 80 - 40) + 'px');
    el.style.animationDelay = i * 70 + 'ms';
    $('bursts').appendChild(el); setTimeout(() => el.remove(), 2200);
  }
}
function openSheet(name) {
  S.sheet = name;
  document.querySelectorAll('.sheet').forEach((s) => (s.hidden = s.id !== 'sheet-' + name));
  $('scrim').hidden = false;
  if (name === 'chat') { S.unread = 0; renderChat(); setTimeout(() => $('chatInput').focus(), 50); }
  if (name === 'add') setTimeout(() => $('linkInput').focus(), 50);
  render();
}
function closeSheet() { S.sheet = ''; document.querySelectorAll('.sheet').forEach((s) => (s.hidden = true)); $('scrim').hidden = true; }

// ---------- gestures on the stage
function bindGestures() {
  const pad = $('touch');
  let y0 = null, x0 = 0, dy = 0, t0 = 0, lastTap = 0, tapTimer = null;
  pad.addEventListener('pointerdown', (e) => { y0 = e.clientY; x0 = e.clientX; dy = 0; t0 = Date.now(); pad.setPointerCapture(e.pointerId); });
  pad.addEventListener('pointermove', (e) => {
    if (y0 === null || sliding) return;
    dy = e.clientY - y0;
    if (isDriver() && Math.abs(dy) > 8) { const h = $('frame').clientHeight; const p = (dy / h) * 100; [['track', 3], ['stage', 1]].forEach(([id, k]) => { $(id).style.transition = 'none'; $(id).style.transform = `translateY(${p / k}%)`; }); }
  });
  const end = (e) => {
    if (y0 === null) return;
    if (sliding) { y0 = null; return; }
    const moved = Math.abs(dy) > 12 || Math.abs(e.clientX - x0) > 12;
    const h = pad.clientHeight; y0 = null;
    if (moved) {
      if (!isDriver()) return nudge();
      const fast = Math.abs(dy) / Math.max(1, Date.now() - t0) > 0.5;
      if (Math.abs(dy) > h * 0.18 || fast) { if (dy < 0 || S.index > 0) return go(dy < 0 ? 1 : -1); }
      ['track', 'stage'].forEach((id) => { $(id).style.transition = 'transform .25s'; $(id).style.transform = ''; });
      return;
    }
    if (S.blocked) { stage.unmute(); S.blocked = false; render(); return; }
    const now = Date.now();
    if (now - lastTap < 300) { clearTimeout(tapTimer); lastTap = 0; react('\u2764\ufe0f'); return; }
    lastTap = now;
    tapTimer = setTimeout(() => togglePlay(), 260);
  };
  pad.addEventListener('pointerup', end);
  pad.addEventListener('pointercancel', () => { y0 = null; ['track', 'stage'].forEach((id) => { $(id).style.transform = ''; }); });
  let wheelAt = 0;
  pad.addEventListener('wheel', (e) => { e.preventDefault(); if (Math.abs(e.deltaY) < 20 || Date.now() - wheelAt < 600) return; wheelAt = Date.now(); go(e.deltaY > 0 ? 1 : -1); }, { passive: false });
  addEventListener('keydown', (e) => {
    if (!stage || S.sheet || /input|textarea/i.test(document.activeElement.tagName)) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); go(1); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); go(-1); }
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  });
}

// ---------- progress bar
function loop() {
  const t = stage && stage.time(), d = stage && stage.duration();
  $('bar').style.width = t != null && d ? Math.min(100, (t / d) * 100) + '%' : '0%';
  requestAnimationFrame(loop);
}

// ---------- room lifecycle
function roomUrl(code) { const u = new URL(location.href); u.search = ''; u.hash = ''; const keep = new URLSearchParams(location.search); keep.set('room', code); ['sharedtext', 'shared'].forEach((k) => keep.delete(k)); u.search = keep.toString(); return u.toString(); }
function newCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; return Array.from({ length: 6 }, () => a[(Math.random() * a.length) | 0]).join(''); }

async function enter(code, creating) {
  me.name = ($('nameInput').value || '').trim().slice(0, 24);
  if (!me.name) { $('nameInput').focus(); $('homeErr').textContent = 'Add your name first, so your friend knows it\u2019s you.'; return; }
  store.set('duo.name', me.name);
  $('homeErr').textContent = '';
  $('goBtn').disabled = $('joinBtn').disabled = true;
  $('goBtn').textContent = 'Connecting\u2026';
  S.room = code;
  history.replaceState(null, '', roomUrl(code));
  try {
    T = await openTransport({ room: code, me });
  } catch (err) {
    $('homeErr').textContent = err.message + '. Check your connection and try again.';
    $('goBtn').disabled = $('joinBtn').disabled = false; $('goBtn').textContent = 'Start a room';
    return;
  }
  document.body.classList.add('in-room');
  stage = createStage($('stage'), { fake: FAKE, onState: onStage });
  voice = createVoice({ send, me, onChange: (v) => { S.voice = v; renderMembers(); render(); } });
  T.onMessage(onMsg); T.onPresence(onPresence);
  window.__duo = { S, me, stage, get T() { return T; }, go, togglePlay, giveTo, sendChat, voice, isDriver };
  bindGestures(); startTicks(); loop();
  if (creating) becomeDriver(true);
  else {
    send({ k: 'hello', from: me.id });
    setTimeout(() => { if (!gotState) { if (S.members.filter((m) => m.id !== me.id).length === 0) becomeDriver(true); else send({ k: 'hello', from: me.id }); } }, 3000);
    setTimeout(() => { if (!gotState) becomeDriver(true); }, 7000);
  }
  const pending = store.get('duo.pending');
  if (pending) { store.set('duo.pending', ''); $('linkInput').value = pending; openSheet('add'); }
  render(); renderMembers();
}

function onStage(ev) {
  if (ev.blocked) { S.blocked = true; render(); }
  if (ev.error) toast(ev.error);
  if (ev.skip && isDriver()) { setTimeout(() => go(1), 1200); return; }
  if (ev.ended) { stage.seek(0); stage.play(); if (isDriver()) sendTick(); return; }
  if (document.hidden) return;
  if (isDriver() && 'playing' in ev && ev.playing !== S.playing && !sliding) { S.playing = ev.playing; sendTick(); render(); }
}

function submitLink() {
  const raw = $('linkInput').value;
  const item = parseLink(raw);
  if (!item) { $('linkErr').textContent = 'That link doesn\u2019t look like a YouTube Short, TikTok or Instagram reel.'; return; }
  $('linkErr').textContent = ''; $('linkInput').value = '';
  if (isDriver()) addItem(item, me.id); else { send({ k: 'add', item, from: me.id }); toast('Sent. It plays after this one'); }
  closeSheet();
}

async function share() {
  const url = roomUrl(S.room);
  const data = { title: 'Duoscroll', text: 'Scroll with me on Duoscroll. Room ' + S.room, url };
  if (navigator.share) { try { await navigator.share(data); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Room link copied'); } catch { openSheet('people'); }
}

// ---------- wire up
function init() {
  $('nameInput').value = store.get('duo.name') || '';
  const shared = q.get('sharedtext') || q.get('shared');
  if (shared) store.set('duo.pending', shared);
  const code = (q.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (code) { $('codeInput').value = code; $('home').classList.add('joining'); $('joinTitle').textContent = 'Join room ' + code; }
  const last = store.get('duo.lastRoom');
  if (shared && !code && last) { $('codeInput').value = last; $('home').classList.add('joining'); $('joinTitle').textContent = 'Back to room ' + last; }
  $('goBtn').onclick = () => { const c = newCode(); store.set('duo.lastRoom', c); enter(c, true); };
  $('joinBtn').onclick = () => { const c = $('codeInput').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (c.length < 4) { $('homeErr').textContent = 'Room codes are 6 letters, like K7QX2M.'; return; } store.set('duo.lastRoom', c); enter(c, false); };
  $('homeForm').onsubmit = (e) => { e.preventDefault(); ($('home').classList.contains('joining') ? $('joinBtn') : $('goBtn')).click(); };
  $('switchNew').onclick = () => { $('home').classList.remove('joining'); history.replaceState(null, '', location.pathname); };
  $('chatBtn').onclick = () => openSheet('chat');
  $('addBtn').onclick = () => openSheet('add');
  $('shareBtn').onclick = share;
  $('roomCode').parentElement.onclick = () => openSheet('people');
  $('avatars').onclick = () => openSheet('people');
  $('reactBtn').onclick = () => $('reactRow').classList.toggle('open');
  $('reactRow').onclick = (e) => { const b = e.target.closest('button'); if (b) { react(b.textContent); $('reactRow').classList.remove('open'); } };
  $('playBtn').onclick = togglePlay;
  $('upBtn').onclick = () => go(-1);
  $('downBtn').onclick = () => go(1);
  $('askBtn').onclick = () => { send({ k: 'ask', from: me.id }); toast('Asked ' + nameOf(S.driver) + ' for control'); };
  $('soundChip').onclick = () => { stage.unmute(); S.blocked = false; render(); };
  $('micBtn').onclick = async () => {
    if (!voice.on) { try { await voice.join(); toast('Voice is on'); } catch { toast('Voice needs microphone access. Allow it in your browser and try again'); } }
    else voice.setMuted(!voice.muted);
  };
  $('leaveVoice').onclick = () => voice.leave();
  $('scrim').onclick = closeSheet;
  document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = closeSheet));
  $('chatForm').onsubmit = (e) => { e.preventDefault(); sendChat($('chatInput').value); $('chatInput').value = ''; };
  $('linkForm').onsubmit = (e) => { e.preventDefault(); submitLink(); };
  $('memberList').onclick = (e) => { const b = e.target.closest('.give'); if (b) giveTo(b.dataset.id); };
  $('copyLink').onclick = async () => { try { await navigator.clipboard.writeText(roomUrl(S.room)); toast('Room link copied'); } catch { toast(roomUrl(S.room)); } };
  $('leaveRoom').onclick = () => { try { voice && voice.leave(); T && T.close(); } catch {} location.href = location.pathname; };
  addEventListener('pagehide', () => { try { voice && voice.leave(); T && T.close(); } catch {} });
  addEventListener('pageshow', (e) => { if (e.persisted && T) location.reload(); });
}
init();

// Install as a real Android app (WebAPK) instead of a Chrome shortcut.
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; const b = document.getElementById('installBtn'); if (b) b.hidden = false; });
addEventListener('appinstalled', () => { const b = document.getElementById('installBtn'); if (b) b.hidden = true; });
document.getElementById('installBtn')?.addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; document.getElementById('installBtn').hidden = true; });
