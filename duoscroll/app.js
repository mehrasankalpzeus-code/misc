import { openTransport } from './transport.js';
import { createStage, parseLink, poster, sourceLink, esc } from './players.js';
import { createVoice } from './voice.js';
import { SEED } from './seed.js';

const q = new URLSearchParams(location.search);
const FAKE = q.get('fake') === '1';
const FAST = q.get('fast') === '1';   // short game timers, for tests
const MAX_PEOPLE = 12;
const GAME = FAST ? { drop: 6000, reel: 2500, reveal: 2500 } : { drop: 60000, reel: 30000, reveal: 9000 };
const LAT = 0.35;          // seconds added for network delay when following
const DRIFT = 1.4;         // seek a follower when it is this far off
const $ = (id) => document.getElementById(id);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

const rid = () => Math.random().toString(36).slice(2, 10);
// Keep the same id through a reload of this tab, so a host who comes back is still the host.
const saved = (() => { try { return JSON.parse(sessionStorage.getItem('duo.me') || 'null'); } catch { return null; } })();
const me = saved && saved.id ? { id: saved.id, name: '', joinedAt: saved.joinedAt } : { id: Date.now().toString(36) + rid().slice(0, 4), name: '', joinedAt: Date.now() };
try { sessionStorage.setItem('duo.me', JSON.stringify({ id: me.id, joinedAt: me.joinedAt })); } catch {}
const S = {
  room: '', epoch: 0, driver: '', queue: [], index: 0, playing: true, members: [], chat: [], unread: 0, sheet: '', blocked: false,
  voice: { on: false, muted: false, others: [] }, inVoice: new Set(),
  // Host-owned room settings, synced with { k:'meta' }. v only goes up; the newest wins.
  meta: { v: 0, host: '', open: false, title: '', mode: 'free', voice: true, banned: [], battle: null },
  likes: {},            // reel id -> [member ids]
  names: {},            // member id -> last known name (scores outlive people leaving)
  hushed: new Set(),    // people I muted for myself
  reports: {},          // host only: reported id -> Set(reporter ids)
  lastChatAt: 0,
};
let T = null, stage = null, voice = null, tickTimer = null, gotState = false, handoff = null, lastSeek = 0;

const isDriver = () => S.driver === me.id;
const nameOf = (id) => (S.members.find((m) => m.id === id) || {}).name || 'Someone';
const cur = () => S.queue[S.index];
const send = (m) => T && T.send({ from: me.id, ...m });
const isHost = () => S.meta.host === me.id;
const banned = (id) => S.meta.banned.includes(id);
const inBattle = () => S.meta.mode === 'battle' && S.meta.battle;
const people = () => S.members.filter((m) => !banned(m.id));

// ---------- feed helpers
function shuffled(list) {
  const a = list.map((x) => ({ ...x, id: rid() }));
  for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function topUp() {
  if (S.queue.length - S.index < 5) S.queue.push(...shuffled(SEED));
  // Keep the synced queue small: drop reels far behind us.
  if (S.index > 40) { const cut = S.index - 30; S.queue.splice(0, cut); S.index -= cut; }
}

// ---------- outgoing state (driver only)
function snap() { const t = stage.time(); return { epoch: S.epoch, driver: S.driver, index: S.index, playing: S.playing, t: t == null ? 0 : t, vid: cur() && cur().vid, rid: cur() && cur().id }; }
function likesForQueue() { const o = {}; for (const it of S.queue) if (S.likes[it.id] && S.likes[it.id].length) o[it.id] = S.likes[it.id]; return o; }
function sendState() { if (isDriver()) send({ k: 'state', ...snap(), queue: S.queue, likes: likesForQueue() }); }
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
  if (st.likes) for (const [id, l] of Object.entries(st.likes)) S.likes[id] = l;
  if (!S.queue.length) return;
  const wasDriver = isDriver();
  S.epoch = st.epoch; S.driver = st.driver;
  gotState = true;
  const item = S.queue[st.index];
  if (!item || (st.rid && item.id !== st.rid)) { send({ k: 'hello' }); return; }
  const want = st.t + (st.playing ? LAT : 0);
  if (!stage.item || stage.item.id !== item.id) {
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
  // Reels from the feed are credited to whoever scrolled to them, for the score.
  let credited = false;
  if (!cur().by && !cur().dj && !cur().bt) { cur().dj = me.id; credited = true; }
  S.queue.length !== grew || credited ? sendState() : send({ k: 'tick', ...snap(), t: 0 });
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
  send({ k: 'state', ...snap(), queue: S.queue, likes: likesForQueue() });
  // Keep resending until the new driver answers, so a lost message can't leave the room driverless.
  const ep = S.epoch; let n = 0; clearInterval(handoff);
  handoff = setInterval(() => { if (S.epoch !== ep || S.driver !== id || ++n > 8) return clearInterval(handoff); send({ k: 'state', ...snap(), queue: S.queue, likes: likesForQueue() }); }, 1000);
  toast(nameOf(id) + ' is driving now');
  closeSheet(); render();
}
function becomeDriver(seedIfEmpty) {
  if (seedIfEmpty && !S.queue.length) { S.queue = shuffled(SEED); S.index = 0; }
  S.driver = me.id; S.epoch += 1; gotState = true;
  if (!stage.item && cur()) { slides(); stage.load(cur(), { t: 0, playing: S.playing }); }
  sendState(); render();
}
function addItem(item, from, now) {
  const it = { ...item, id: rid(), by: from };
  S.queue.splice(S.index + 1, 0, it);
  // Party mode: the DJ's picks play right away.
  if (now) { go(1); toast((from === me.id ? 'You' : nameOf(from)) + ' put on a new reel'); return; }
  sendState();
  toast((from === me.id ? 'You' : nameOf(from)) + ' added a reel. It\u2019s up next');
  render();
}

// ---------- room settings (host)
function acceptMeta(m) {
  if (!m || typeof m.v !== 'number') return;
  if (m.v < S.meta.v || (m.v === S.meta.v && !(m.host < S.meta.host))) return;
  const was = S.meta;
  S.meta = { ...S.meta, ...m, banned: Array.isArray(m.banned) ? m.banned : [] };
  afterMeta(was);
}
function setMeta(patch) {
  const was = S.meta;
  S.meta = { ...S.meta, ...patch, v: S.meta.v + 1, host: patch.host || S.meta.host || me.id };
  send({ k: 'meta', meta: S.meta });
  afterMeta(was);
}
function afterMeta(was) {
  if (banned(me.id)) return kickedOut();
  if (was.mode !== S.meta.mode) toast(S.meta.mode === 'party' ? 'Party mode: ' + nameOf(S.meta.host) + ' is the DJ' : S.meta.mode === 'battle' ? 'Battle mode is on' : 'Free scroll mode');
  if (was.host && was.host !== S.meta.host && S.meta.host === me.id) toast('You\u2019re the host now');
  if (S.meta.open && !S.meta.voice && voice && voice.on) { voice.leave(); toast('The host turned voice off'); }
  for (const id of S.meta.banned) voice && voice.hush(id, true);
  if (isHost()) advertise(true);
  renderGame(); renderMembers(); render();
}
function kickedOut() {
  store.set('duo.banned.' + S.room, '1');
  try { voice && voice.leave(); T && T.close(); } catch {}
  T = null; stage && stage.clear && stage.clear();
  document.body.classList.remove('in-room');
  $('homeErr').textContent = 'The host removed you from that party.';
  $('goBtn').disabled = $('joinBtn').disabled = false; $('goBtn').textContent = 'Start a room';
  $('home').classList.remove('joining');
  const keep = new URLSearchParams(location.search); ['room', 'sharedtext', 'shared'].forEach((k) => keep.delete(k));
  history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : ''));
  $('lobbyList').innerHTML = ''; $('lobby').hidden = true;
  watchLobby();
}

// ---------- likes, combos and the score
const liked = (itemId, id = me.id) => (S.likes[itemId] || []).includes(id);
const ownerOf = (it) => it && (it.bt ? (S.meta.battle && S.meta.battle.owners && S.meta.battle.owners[it.id]) : it.by || it.dj);
function toggleLike(force) {
  const it = cur(); if (!it) return;
  if (it.bt && ownerOf(it) === me.id) return toast('That one\u2019s your pick, so you can\u2019t vote for it');
  const on = force === undefined ? !liked(it.id) : force;
  if (on === liked(it.id)) { if (on) burst('\u2764\ufe0f'); return; }
  applyLike({ from: me.id, item: it.id, on });
  send({ k: 'like', item: it.id, on });
  if (on) burst('\u2764\ufe0f');
}
const COMBO = ['', '', 'Double', 'Triple', 'Quad', 'Mega'];
function applyLike(m) {
  if (typeof m.item !== 'string') return;
  const l = new Set(S.likes[m.item] || []);
  const before = l.size;
  m.on ? l.add(m.from) : l.delete(m.from);
  S.likes[m.item] = [...l];
  const it = S.queue.find((x) => x.id === m.item);
  if (it && l.size > before) {
    const room = people().length;
    const owner = ownerOf(it);
    const voters = people().filter((p) => p.id !== (it.bt ? owner : null)).length;
    if (l.size >= 2) showCombo(l.size >= voters && voters >= 2 ? 'Squad combo' : COMBO[Math.min(l.size, 5)] + ' like', l.size, room);
    // The driver stamps the combo on the reel, so every phone scores it the same way.
    if (isDriver() && voters >= 2 && l.size >= voters && !it.combo) { it.combo = 1; sendState(); }
  }
  renderLike(); renderScores();
}
function streak() {
  let n = 0;
  for (let i = S.index; i >= 0; i--) { if (S.queue[i] && S.queue[i].combo) n++; else if (i !== S.index) break; }
  return n;
}
function showCombo(text, n) {
  const el = $('combo');
  const s = streak();
  el.innerHTML = `<b>${esc(text)}</b><span>${n} likes${s >= 2 ? ' \u00b7 \ud83d\udd25 ' + s + ' in a row' : ''}</span>`;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}
// Free-scroll score: 10 points to whoever brought a reel for each like it gets from someone else,
// doubled when the whole room liked it. Every like you give that someone else shares earns you 2.
function freeScores() {
  const pts = {};
  for (const it of S.queue) {
    if (it.bt) continue;
    const l = S.likes[it.id] || []; if (!l.length) continue;
    const owner = ownerOf(it);
    const fromOthers = l.filter((id) => id !== owner).length;
    if (owner && fromOthers) pts[owner] = (pts[owner] || 0) + fromOthers * 10 * (it.combo ? 2 : 1);
    if (l.length >= 2) for (const id of l) pts[id] = (pts[id] || 0) + 2;
  }
  return pts;
}

// ---------- battle mode (run by the host's phone)
function startBattle(rounds) {
  if (!isHost()) return;
  const players = people().map((m) => m.id);
  if (players.length < 2) return toast('Battle needs at least 2 people. Invite someone first');
  if (!isDriver()) { S.driver = me.id; S.epoch += 1; sendState(); }
  setMeta({ mode: 'battle', battle: { round: 1, rounds, phase: 'drop', endsAt: Date.now() + GAME.drop, drops: {}, owners: {}, players, scores: {}, results: [], names: Object.fromEntries(players.map((id) => [id, nameOf(id)])) } });
  closeSheet();
}
function dropPick(item) {
  const b = inBattle(); if (!b || b.phase !== 'drop') return;
  if (isHost()) takeDrop(me.id, item); else send({ k: 'drop', item });
  S.myDrop = b.round; renderGame(); toast('Locked in. Waiting for the others');
}
function takeDrop(from, item) {
  const b = inBattle(); if (!isHost() || !b || b.phase !== 'drop' || !b.players.includes(from)) return;
  if (!item || !['yt', 'tt', 'ig', 'fake'].includes(item.src) || typeof item.vid !== 'string') return;
  const drops = { ...b.drops, [from]: { src: item.src, vid: item.vid.slice(0, 64), url: typeof item.url === 'string' ? item.url.slice(0, 300) : undefined, title: typeof item.title === 'string' ? item.title.slice(0, 120) : undefined } };
  setMeta({ battle: { ...b, drops } });
}
function randomPick() { const s = SEED[(Math.random() * SEED.length) | 0]; return { ...s }; }
function battleLoop() {
  const b = inBattle();
  if (!b || !isHost()) return;
  const now = Date.now();
  const present = new Set(people().map((m) => m.id));
  if (b.phase === 'drop') {
    const waiting = b.players.filter((id) => present.has(id) && !b.drops[id]);
    if (waiting.length && now < b.endsAt) return;
    // Everyone left without a pick gets a surprise reel from the feed.
    const drops = { ...b.drops };
    b.players.filter((id) => present.has(id) && !drops[id]).forEach((id) => (drops[id] = randomPick()));
    const owners = { ...b.owners };
    const items = shuffled(Object.entries(drops).map(([id, it]) => ({ ...it, owner: id }))).map((it) => { owners[it.id] = it.owner; const { owner, by, dj, ...rest } = it; return { ...rest, bt: b.round }; });
    if (!isDriver()) { S.driver = me.id; S.epoch += 1; }
    S.queue.splice(S.index + 1, 0, ...items);
    setMeta({ battle: { ...b, drops, owners, roundItems: items.map((x) => ({ id: x.id, title: x.title || '', src: x.src })), phase: 'watch', endsAt: 0 } });
    go(1);
  } else if (b.phase === 'watch') {
    const it = cur();
    if (it && it.bt === b.round) {
      // Each pick gets a fair window, then the feed moves on by itself.
      if (S.reelId !== it.id) { S.reelId = it.id; S.reelAt = now; }
      if (now - S.reelAt > GAME.reel && !sliding) go(1);
      return;
    }
    if (S.queue.slice(0, S.index).some((x) => x.bt === b.round)) finishRound(b);
  } else if (b.phase === 'reveal' && now > b.endsAt) {
    if (b.round >= b.rounds) setMeta({ battle: { ...b, phase: 'podium', endsAt: 0 } });
    else setMeta({ battle: { ...b, round: b.round + 1, phase: 'drop', endsAt: now + GAME.drop, drops: {}, roundItems: [] } });
  }
}
// Round score: 100 points per like on your pick from someone else, plus 50 when every other player liked it.
function finishRound(b) {
  const scores = { ...b.scores };
  const rows = (b.roundItems || []).map((it) => {
      const owner = b.owners[it.id];
      const likers = (S.likes[it.id] || []).filter((id) => id !== owner);
      const others = b.players.filter((id) => id !== owner).length;
      const pts = likers.length * 100 + (others && likers.length >= others ? 50 : 0);
      scores[owner] = (scores[owner] || 0) + pts;
      return { owner, pts, likes: likers.length, title: it.title, src: it.src };
    }).sort((x, y) => y.pts - x.pts);
  const results = [...b.results, { round: b.round, rows }];
  setMeta({ battle: { ...b, scores, results, phase: 'reveal', endsAt: Date.now() + GAME.reveal } });
}
function endBattle() { if (isHost()) setMeta({ mode: S.meta.open ? 'party' : 'free', battle: null }); }

// ---------- safety for open parties
function moderate(action, id) {
  if (id === me.id) return;
  if (action === 'mute') {
    S.hushed.has(id) ? S.hushed.delete(id) : S.hushed.add(id);
    voice && voice.hush(id, S.hushed.has(id));
    toast(S.hushed.has(id) ? nameOf(id) + ' is muted for you' : nameOf(id) + ' is unmuted');
  } else if (action === 'report') {
    S.hushed.add(id); voice && voice.hush(id, true);
    if (isHost()) takeReport(id, me.id); else send({ k: 'report', about: id });
    toast('Reported and muted. The host can remove them');
  } else if (action === 'kick' && isHost()) {
    setMeta({ banned: [...new Set([...S.meta.banned, id])] });
    toast(nameOf(id) + ' was removed');
  }
  renderMembers();
}
function takeReport(about, from) {
  if (!isHost() || about === me.id) return;
  const set = S.reports[about] || (S.reports[about] = new Set());
  set.add(from);
  // Two separate reports remove someone without waiting for the host.
  if (set.size >= 2 && !banned(about)) { setMeta({ banned: [...S.meta.banned, about] }); toast(nameOf(about) + ' was removed after 2 reports'); return; }
  toast(nameOf(about) + ' was reported', [['Remove', () => moderate('kick', about)]]);
}
function cleanChat(text) {
  // Open parties hide links in chat, so strangers can't post scam or shock links.
  return S.meta.open ? text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link hidden]').replace(/\b\S+\.(?:com|net|org|io|ly|gg|xyz|ru|me|co)(?:\/\S*)?/gi, '[link hidden]') : text;
}

// ---------- open-party lobby
let lobby = null, lobbyHost = null, advAt = 0, advTimer = null;
function lobbyEntry() {
  const it = cur();
  return { id: 'room-' + S.room, room: S.room, title: S.meta.title || nameOf(S.meta.host) + '\u2019s party', host: nameOf(S.meta.host), count: people().length, max: MAX_PEOPLE, mode: S.meta.mode, now: it ? (it.title || SRC[it.src] + ' reel').slice(0, 80) : '', joinedAt: me.joinedAt };
}
async function advertise(force) {
  if (!S.meta.open || !isHost() || !T) { if (lobbyHost) { try { lobbyHost.close(); } catch {} lobbyHost = null; } return; }
  if (!force && Date.now() - advAt < 3000) { clearTimeout(advTimer); advTimer = setTimeout(() => advertise(true), 3000); return; }
  advAt = Date.now();
  try {
    if (!lobbyHost) lobbyHost = await openTransport({ room: 'lobby', me: lobbyEntry() });
    else lobbyHost.track(lobbyEntry());
  } catch (e) { console.warn('lobby', e); }
}
async function watchLobby() {
  try { lobby = await openTransport({ room: 'lobby', listen: true }); } catch { return; }
  lobby.onPresence((list) => {
    const rooms = list.filter((x) => x && x.room && typeof x.room === 'string').sort((a, b) => b.count - a.count).slice(0, 20);
    $('lobby').hidden = !rooms.length;
    $('lobbyList').innerHTML = rooms.map((r) => `<li><div><b>${esc(String(r.title || 'Open party').slice(0, 40))}</b><span>${esc(String(r.mode === 'battle' ? 'Battle' : r.mode === 'party' ? 'Party' : 'Free scroll'))} \u00b7 ${Math.min(+r.count || 0, 99)} of ${+r.max || MAX_PEOPLE}${r.now ? ' \u00b7 ' + esc(String(r.now).slice(0, 40)) : ''}</span></div><button class="ghost" data-room="${esc(String(r.room).replace(/[^A-Z0-9]/g, ''))}" ${+r.count >= (+r.max || MAX_PEOPLE) ? 'disabled' : ''}>${+r.count >= (+r.max || MAX_PEOPLE) ? 'Full' : 'Join'}</button></li>`).join('');
  });
}

// ---------- incoming
function onMsg(m) {
  if (!m || !m.k) return;
  if (m.from && banned(m.from) && m.k !== 'hello') return;
  // People someone muted can't reach them with chat or reactions.
  if (m.from && S.hushed.has(m.from) && (m.k === 'chat' || m.k === 'react')) return;
  switch (m.k) {
    case 'hello': if (isDriver()) sendState(); if (isHost()) send({ k: 'meta', meta: S.meta }); break;
    case 'rejoined': if (isDriver()) sendState(); else send({ k: 'hello' }); break;
    case 'state': case 'tick': if (!banned(m.driver)) apply(m); break;
    case 'meta': acceptMeta(m.meta); break;
    case 'add': if (isDriver()) onAddRequest(m.item, m.from); break;
    case 'suggest': if (isHost()) suggestToast(m.item, m.from); break;
    case 'ask': if (isDriver()) askToast(m.from); break;
    case 'take': if (isDriver() && m.from === S.meta.host) giveTo(m.from); break;
    case 'chat': pushChat(m); break;
    case 'react': burst(m.e); break;
    case 'like': if (m.from) applyLike(m); break;
    case 'drop': takeDrop(m.from, m.item); break;
    case 'report': takeReport(m.about, m.from); break;
    case 'rtc': case 'voice':
      if (m.k === 'voice') { m.on ? S.inVoice.add(m.from) : S.inVoice.delete(m.from); renderMembers(); }
      voice.handle(m).catch((e) => console.warn('voice', e)); break;
  }
}

function onAddRequest(item, from) {
  if (!item || !['yt', 'tt', 'ig', 'fake'].includes(item.src) || typeof item.vid !== 'string') return;
  item = { src: item.src, vid: item.vid.slice(0, 64), url: typeof item.url === 'string' ? item.url.slice(0, 300) : undefined };
  // In party mode the host is the DJ, and in open parties strangers suggest instead of adding.
  if ((S.meta.mode === 'party' || S.meta.open) && from !== S.meta.host) {
    if (isHost()) suggestToast(item, from);
    else send({ k: 'suggest', item, from });
    return;
  }
  addItem(item, from);
}

function suggestToast(item, from) {
  if (!item || !['yt', 'tt', 'ig', 'fake'].includes(item.src)) return;
  toast(nameOf(from) + ' suggests a reel', [['Play it', () => (isDriver() ? addItem(item, from, S.meta.mode === 'party') : send({ k: 'add', item }))]]);
}

function onPresence(list) {
  const prevMembers = S.members;
  const before = new Set(prevMembers.map((m) => m.id));
  S.members = list.filter((m) => m && m.id && !m.viewer).slice().sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1));
  for (const m of S.members) S.names[m.id] = m.name;
  const ids = S.members.map((m) => m.id);
  // A full room: the newest arrival steps back out.
  if (S.members.length > MAX_PEOPLE && S.members[S.members.length - 1].id === me.id && S.members.findIndex((m) => m.id === me.id) >= MAX_PEOPLE) {
    try { T.close(); } catch {} T = null; document.body.classList.remove('in-room'); $('homeErr').textContent = 'That room is full (' + MAX_PEOPLE + ' people).'; $('goBtn').disabled = $('joinBtn').disabled = false; $('goBtn').textContent = 'Start a room'; return;
  }
  for (const m of S.members) if (!before.has(m.id) && m.id !== me.id && before.size && !banned(m.id)) toast(m.name + ' joined');
  for (const old of prevMembers) if (!ids.includes(old.id) && old.id !== me.id) { toast(old.name + ' left'); S.inVoice.delete(old.id); }
  voice && voice.prune(ids);
  // Driver left: the longest-present member who has the feed takes over.
  if (gotState && S.driver && !ids.includes(S.driver)) {
    const next = people().find((m) => m.id !== S.driver);
    if (next && next.id === me.id) { becomeDriver(false); toast('Driver left, so you\u2019re driving'); }
  }
  // Host left: the longest-present person becomes host.
  if (S.meta.host && !ids.includes(S.meta.host)) {
    const next = people().find((m) => m.id !== S.meta.host);
    if (next && next.id === me.id) setMeta({ host: me.id });
  }
  if (isHost() && S.meta.open) advertise();
  if (isDriver() && S.members.some((m) => !before.has(m.id) && m.id !== me.id)) sendState();
  if (isHost() && S.members.some((m) => !before.has(m.id) && m.id !== me.id)) send({ k: 'meta', meta: S.meta });
  renderMembers(); renderScores(); render();
}

// ---------- chat + reactions
function pushChat(m) {
  if (typeof m.text !== 'string') return;
  m = { ...m, text: cleanChat(m.text.slice(0, 500)), name: String(m.name || nameOf(m.from)).slice(0, 24) };
  S.chat.push(m); if (S.chat.length > 150) S.chat.shift();
  if (S.sheet !== 'chat' && m.from !== me.id) { S.unread++; floatMsg(m); }
  renderChat(); render();
}
function sendChat(text) {
  text = cleanChat(text.trim().slice(0, S.meta.open ? 200 : 500));
  if (!text) return;
  if (S.meta.open && Date.now() - S.lastChatAt < 2000) { toast('Slow mode is on in open parties. Wait a second'); return; }
  S.lastChatAt = Date.now();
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
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  heartFill: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" fill="currentColor"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8"/>', send: '<path d="M4 12l16-8-6 16-3-7z"/>', sound: '<path d="M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/>',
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
  const locked = (S.meta.mode === 'party' || inBattle()) && !isHost();
  $('askBtn').hidden = drv || !S.driver || locked;
  $('askBtn').textContent = isHost() ? 'Take control' : 'Ask to drive';
  $('modeChip').textContent = inBattle() ? 'Battle \u00b7 round ' + S.meta.battle.round + ' of ' + S.meta.battle.rounds : S.meta.mode === 'party' ? (isHost() ? 'Party \u00b7 you\u2019re the DJ' : 'Party \u00b7 ' + nameOf(S.meta.host) + ' is the DJ') : 'Free scroll';
  $('modeChip').classList.toggle('open', !!S.meta.open);
  $('openTag').hidden = !S.meta.open;
  const voiceOff = S.meta.open && !S.meta.voice;
  $('micBtn').disabled = voiceOff && !S.voice.on;
  $('micWrap').classList.toggle('off', voiceOff);
  $('navBtns').hidden = !drv;
  if (it) {
    $('title').textContent = it.title || (SRC[it.src] + ' reel');
    const who = it.bt ? '<span class="mystery">Mystery pick</span>' : it.by ? '<span>added by ' + esc(it.by === me.id ? 'you' : nameOf(it.by)) + '</span>' : '';
    $('meta').innerHTML = `<span class="src src-${it.src}">${SRC[it.src]}</span>${it.author ? '<span>' + esc(it.author) + '</span>' : ''}${who}`;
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
  $('micLabel').textContent = voiceOff ? 'Voice off' : !S.voice.on ? 'Voice' : S.voice.muted ? 'Muted' : 'Live';
  renderLike();
  $('leaveVoice').hidden = !S.voice.on;
  $('soundChip').hidden = !S.blocked;
  $('bg').style.backgroundImage = it && poster(it) ? `url("${poster(it)}")` : '';
  $('roomCode').textContent = S.room;
}

function renderMembers() {
  const ms = S.members;
  $('avatars').innerHTML = ms.slice(0, 5).map((m) => `<span class="av${m.id === S.driver ? ' drv' : ''}${S.inVoice.has(m.id) || (m.id === me.id && S.voice.on) ? ' vc' : ''}" style="--h:${hue(m.id)}" title="${esc(m.name)}">${esc((m.name || '?').slice(0, 1).toUpperCase())}</span>`).join('') + (ms.length > 5 ? `<span class="av more">+${ms.length - 5}</span>` : '');
  const canPass = isDriver() && (!S.meta.open && S.meta.mode !== 'party' || isHost()) && !inBattle();
  $('memberList').innerHTML = people().map((m) => {
    const tags = (m.id === S.meta.host ? '<span class="tag host">Host</span>' : '') + (m.id === S.driver ? '<span class="tag">Driving</span>' : '');
    const acts = m.id === me.id ? '' : [
      canPass && m.id !== S.driver ? `<button class="act" data-act="give" data-id="${esc(m.id)}">Pass control</button>` : '',
      `<button class="act" data-act="mute" data-id="${esc(m.id)}">${S.hushed.has(m.id) ? 'Unmute' : 'Mute'}</button>`,
      S.meta.open || isHost() ? `<button class="act" data-act="report" data-id="${esc(m.id)}">Report</button>` : '',
      isHost() ? `<button class="act danger" data-act="kick" data-id="${esc(m.id)}">Remove</button>` : '',
    ].join('');
    return `<li><span class="av" style="--h:${hue(m.id)}">${esc((m.name || '?').slice(0, 1).toUpperCase())}</span><span class="nm">${esc(m.name)}${m.id === me.id ? ' (you)' : ''}${tags}</span><span class="acts">${acts}</span></li>`;
  }).join('');
  $('soloNote').hidden = people().length > 1;
  $('peopleCount').textContent = people().length + ' of ' + MAX_PEOPLE;
}

function renderLike() {
  const it = cur(); if (!it || !$('likeBtn')) return;
  const n = (S.likes[it.id] || []).length;
  const mine = liked(it.id);
  $('likeBtn').classList.toggle('on', mine);
  $('likeBtn').innerHTML = `${ic(mine ? 'heartFill' : 'heart')}<small>${n || 'Like'}</small>`;
}

function scoreRows() {
  const b = inBattle();
  const pts = b ? b.scores : freeScores();
  const ids = new Set([...people().map((m) => m.id), ...Object.keys(pts)]);
  return [...ids].map((id) => ({ id, name: (b && b.names[id]) || S.names[id] || nameOf(id), pts: pts[id] || 0 })).sort((x, y) => y.pts - x.pts);
}
function renderScores() {
  if (!$('scoreList')) return;
  const rows = scoreRows();
  $('scoreTitle').textContent = inBattle() ? 'Battle scores' : 'Vibe scores';
  $('scoreList').innerHTML = rows.map((r, i) => `<li class="${r.id === me.id ? 'mine' : ''}"><span class="rk">${i + 1}</span><span class="av" style="--h:${hue(r.id)}">${esc((r.name || '?').slice(0, 1).toUpperCase())}</span><span class="nm">${esc(r.name)}${r.id === me.id ? ' (you)' : ''}</span><b>${r.pts}</b></li>`).join('');
}

// Battle screens: pick, watch, reveal, podium.
let tickUI = null;
function renderGame() {
  const b = inBattle();
  document.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x.dataset.mode === S.meta.mode));
  $('hostOnly').hidden = !isHost();
  $('guestNote').hidden = isHost();
  $('guestNote').textContent = nameOf(S.meta.host) + ' is the host and picks the mode.';
  $('openToggle').checked = !!S.meta.open; $('voiceToggle').checked = !!S.meta.voice;
  $('voiceRow').hidden = !S.meta.open;
  $('endBattle').hidden = !(b && isHost());
  const box = $('battle');
  const typed = $('dropInput') ? $('dropInput').value : '';
  if (!b || b.phase === 'watch') { box.hidden = true; box.className = ''; renderScores(); return; }
  box.hidden = false; box.className = 'phase-' + b.phase;
  const player = b.players.includes(me.id);
  const dropped = Object.keys(b.drops || {});
  if (b.phase === 'drop') {
    const mine = !!(b.drops && b.drops[me.id]);
    box.innerHTML = `<div class="bcard"><p class="kick">Round ${b.round} of ${b.rounds}</p><h3>Drop your best reel</h3><p class="sub">Everyone watches every pick without names. Likes from the others score points. Get the whole squad to like it for a bonus.</p>
      ${player && !mine ? `<form id="dropForm" class="send-row"><input id="dropInput" placeholder="Paste a Short, TikTok or reel link" inputmode="url" autocomplete="off"><button aria-label="Lock in">${ic('send')}</button></form><p id="dropErr" class="err"></p><button id="dropRandom" class="ghost wide">Surprise me</button>` : player ? '<p class="locked">You\u2019re locked in</p>' : '<p class="locked">You\u2019re watching this battle. You can still like picks.</p>'}
      <div class="who">${b.players.map((id) => `<span class="av${dropped.includes(id) ? ' done' : ''}" style="--h:${hue(id)}" title="${esc(b.names[id] || '')}">${esc((b.names[id] || '?').slice(0, 1).toUpperCase())}</span>`).join('')}</div>
      <p class="timer" id="battleTimer"></p></div>`;
    const f = $('dropForm');
    if (f) {
      $('dropInput').value = typed;
      f.onsubmit = (e) => { e.preventDefault(); const it = parseLink($('dropInput').value); if (!it) { $('dropErr').textContent = 'That link doesn\u2019t look like a Short, TikTok or reel.'; return; } dropPick(it); };
      $('dropRandom').onclick = () => dropPick(randomPick());
    }
  } else if (b.phase === 'reveal') {
    const last = b.results[b.results.length - 1] || { rows: [] };
    box.innerHTML = `<div class="bcard"><p class="kick">Round ${b.round} results</p><h3>${last.rows[0] && last.rows[0].pts ? esc(b.names[last.rows[0].owner] || 'Someone') + ' takes it' : 'Nobody scored'}</h3>
      <ol class="reveal">${last.rows.map((r) => `<li><span class="av" style="--h:${hue(r.owner)}">${esc((b.names[r.owner] || '?').slice(0, 1).toUpperCase())}</span><span class="nm">${esc(b.names[r.owner] || 'Someone')}<small>${esc(r.title || SRC[r.src] + ' reel')}</small></span><b>+${r.pts}</b></li>`).join('')}</ol>
      <p class="timer" id="battleTimer"></p></div>`;
  } else if (b.phase === 'podium') {
    const rows = b.players.map((id) => ({ id, name: b.names[id], pts: b.scores[id] || 0 })).sort((x, y) => y.pts - x.pts);
    const p = [rows[1], rows[0], rows[2]];
    box.innerHTML = `<div class="bcard podium-card"><div class="confetti" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<i style="--i:${i};--x:${(i * 37) % 100}%;--h:${(i * 47) % 360}"></i>`).join('')}</div><p class="kick">Final</p><h3>${esc(rows[0].name)} wins</h3>
      <div class="podium">${p.map((r, i) => r ? `<div class="step s${[2, 1, 3][i]}"><span class="av" style="--h:${hue(r.id)}">${esc((r.name || '?').slice(0, 1).toUpperCase())}</span><b>${esc(r.name)}</b><small>${r.pts}</small><div class="block">${[2, 1, 3][i]}</div></div>` : '<div class="step empty"></div>').join('')}</div>
      ${isHost() ? '<div class="row2"><button id="againBtn" class="primary">Play again</button><button id="backFree" class="ghost">Back to scrolling</button></div>' : '<p class="sub">The host can start another round.</p>'}</div>`;
    if (isHost()) { $('againBtn').onclick = () => startBattle(b.rounds); $('backFree').onclick = endBattle; }
  }
  clearInterval(tickUI);
  tickUI = setInterval(() => { const el = $('battleTimer'); const bb = inBattle(); if (!el || !bb || !bb.endsAt) return; el.textContent = Math.max(0, Math.ceil((bb.endsAt - Date.now()) / 1000)) + 's'; }, 250);
}

function renderChat() {
  $('chatLog').innerHTML = S.chat.filter((m) => !S.hushed.has(m.from) && !banned(m.from)).map((m) => `<li class="${m.from === me.id ? 'mine' : ''}"><b style="--h:${hue(m.from)}">${esc(m.from === me.id ? 'You' : m.name)}</b><span>${esc(m.text)}</span></li>`).join('') || '<li class="empty">Say something about this reel.</li>';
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
    if (now - lastTap < 300) { clearTimeout(tapTimer); lastTap = 0; toggleLike(true); return; }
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

async function enter(code, creating, open) {
  if (store.get('duo.banned.' + code)) { $('homeErr').textContent = 'The host removed you from that party.'; return; }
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
  window.__duo = { S, me, stage, get T() { return T; }, go, togglePlay, giveTo, sendChat, voice, isDriver, isHost, toggleLike, setMeta, startBattle, moderate, freeScores, scoreRows };
  if (lobby) { try { lobby.close(); } catch {} lobby = null; }
  setInterval(battleLoop, 500);
  bindGestures(); startTicks(); loop();
  if (creating) { becomeDriver(true); setMeta({ host: me.id, open: !!open, mode: open ? 'party' : 'free', voice: !open, title: open ? me.name + '\u2019s party' : '' }); }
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
  if (ev.ended && inBattle() && isDriver() && cur() && cur().bt) { go(1); return; }
  if (ev.ended) { stage.seek(0); stage.play(); if (isDriver()) sendTick(); return; }
  if (document.hidden) return;
  if (isDriver() && 'playing' in ev && ev.playing !== S.playing && !sliding) { S.playing = ev.playing; sendTick(); render(); }
}

function submitLink() {
  const raw = $('linkInput').value;
  const item = parseLink(raw);
  if (!item) { $('linkErr').textContent = 'That link doesn\u2019t look like a YouTube Short, TikTok or Instagram reel.'; return; }
  $('linkErr').textContent = ''; $('linkInput').value = '';
  const dj = S.meta.mode === 'party' && isHost();
  if (isDriver()) addItem(item, me.id, dj);
  else if ((S.meta.mode === 'party' || S.meta.open) && !isHost()) { send({ k: 'suggest', item }); toast('Sent to ' + nameOf(S.meta.host) + ' as a suggestion'); }
  else { send({ k: 'add', item }); toast('Sent. It plays after this one'); }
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
  $('goBtn').onclick = () => { const c = newCode(); store.set('duo.lastRoom', c); enter(c, true, $('home').classList.contains('open-mode')); };
  document.querySelectorAll('[data-kind]').forEach((b) => (b.onclick = () => { const o = b.dataset.kind === 'open'; $('home').classList.toggle('open-mode', o); document.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); $('goBtn').textContent = o ? 'Start an open party' : 'Start a room'; }));
  $('lobbyList').onclick = (e) => { const b = e.target.closest('[data-room]'); if (!b || b.disabled) return; $('codeInput').value = b.dataset.room; $('joinBtn').click(); };
  watchLobby();
  $('likeBtn').onclick = () => toggleLike();
  $('gameBtn').onclick = () => { renderScores(); renderGame(); openSheet('game'); };
  document.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => {
    if (!isHost()) return toast(nameOf(S.meta.host) + ' is the host and picks the mode');
    const m = b.dataset.mode;
    if (m === 'battle') return startBattle(+$('roundsPick').value || 3);
    if (m === 'party' && !isDriver()) { S.driver = me.id; S.epoch += 1; sendState(); }
    setMeta({ mode: m, battle: null }); closeSheet();
  }));
  $('openToggle').onchange = (e) => { if (isHost()) setMeta({ open: e.target.checked, voice: e.target.checked ? false : true, title: S.meta.title || me.name + '\u2019s party' }); };
  $('voiceToggle').onchange = (e) => { if (isHost()) setMeta({ voice: e.target.checked }); };
  $('endBattle').onclick = () => { endBattle(); closeSheet(); };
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
  $('askBtn').onclick = () => { if (isHost()) { send({ k: 'take' }); return; } send({ k: 'ask' }); toast('Asked ' + nameOf(S.driver) + ' for control'); };
  $('soundChip').onclick = () => { stage.unmute(); S.blocked = false; render(); };
  $('micBtn').onclick = async () => {
    if (!voice.on && S.meta.open && !S.meta.voice) return toast('Voice is off in this open party');
    if (!voice.on) { try { await voice.join(); toast('Voice is on'); } catch { toast('Voice needs microphone access. Allow it in your browser and try again'); } }
    else voice.setMuted(!voice.muted);
  };
  $('leaveVoice').onclick = () => voice.leave();
  $('scrim').onclick = closeSheet;
  document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = closeSheet));
  $('chatForm').onsubmit = (e) => { e.preventDefault(); sendChat($('chatInput').value); $('chatInput').value = ''; };
  $('linkForm').onsubmit = (e) => { e.preventDefault(); submitLink(); };
  $('memberList').onclick = (e) => { const b = e.target.closest('.act'); if (!b) return; if (b.dataset.act === 'give') giveTo(b.dataset.id); else moderate(b.dataset.act, b.dataset.id); };
  $('copyLink').onclick = async () => { try { await navigator.clipboard.writeText(roomUrl(S.room)); toast('Room link copied'); } catch { toast(roomUrl(S.room)); } };
  $('leaveRoom').onclick = () => { try { voice && voice.leave(); T && T.close(); } catch {} location.href = location.pathname; };
  addEventListener('pagehide', () => { try { voice && voice.leave(); T && T.close(); } catch {} });
  addEventListener('pageshow', (e) => { if (e.persisted && T) location.reload(); });
}
init();

// Android: a reel shared from TikTok, YouTube or Instagram lands here without reloading the room.
if ('launchQueue' in window) window.launchQueue.setConsumer((p) => {
  if (!p || !p.targetURL) return;
  const u = new URL(p.targetURL);
  const shared = u.searchParams.get('sharedtext') || u.searchParams.get('shared');
  if (!shared) return;
  if (!T) { store.set('duo.pending', shared); return; }
  const item = parseLink(shared);
  if (!item) return toast('That share didn\u2019t include a Short, TikTok or reel link');
  $('linkInput').value = shared; submitLink();
});

// Install as a real Android app (WebAPK) instead of a Chrome shortcut.
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; const b = document.getElementById('installBtn'); if (b) b.hidden = false; });
addEventListener('appinstalled', () => { const b = document.getElementById('installBtn'); if (b) b.hidden = true; });
document.getElementById('installBtn')?.addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; document.getElementById('installBtn').hidden = true; });
