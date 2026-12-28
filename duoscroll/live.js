// Live screen: one person streams their phone screen (Instagram, YouTube, anything) into the room
// from the Duoscroll Android app. Everyone else watches it here, reacts, chats and can talk to them.
//
// Messages (all go through the room transport, same as everything else):
//   { k:'live', from, on:true|false, name, n }   streamer heartbeat every 3 s, n = people watching
//   { k:'scr', from, to, hi:1 }                   viewer asks the streamer for the picture
//   { k:'scr', from, to, desc:{type,sdp} }        offer (streamer) / answer (viewer)
//   { k:'scr', from, to, cand:{...} }             ICE candidate
//   { k:'scr', from, to, bye:1 }                  viewer stopped watching
//   { k:'scr', from, to, full:1 }                 streamer has no room for another viewer
// The streamer makes the offer. The viewer answers and can send their mic back on the same connection,
// so the person scrolling hears their friends over Instagram.

import { CONFIG } from './config.js';

const STALE = 9000;

export function createLive({ send, me, onChange = () => {}, micTrack = () => null }) {
  const ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, ...(CONFIG.turnServers || [])];
  let live = null;            // { id, name, n, at } of whoever is streaming now
  let pc = null, pcFor = '', pending = [], askedAt = 0, video = null, stream = null, state = 'idle';
  let mine = { on: false, n: 0 };   // when this phone is the one streaming (inside the Android app)
  const native = typeof window !== 'undefined' && window.DuoNative ? window.DuoNative : null;

  let waitSince = 0, slow = false;   // how long a friend has been stuck joining
  // Pass the remote: a friend asks, the person who is live passes it, and the friend goes live instead.
  let asks = [], askedAt2 = 0, turn = null;
  const asked = () => !!askedAt2 && Date.now() - askedAt2 < 45000;
  const snapshot = () => ({ live, state, stream, slow, mine: { ...mine }, native: !!native, asks: asks.slice(), asked: asked(), turn });
  const changed = () => onChange(snapshot());

  // The Android app calls these.
  if (typeof window !== 'undefined') {
    window.__duoNative = {
      onLive(on, n) { mine = { on: !!on, n: +n || 0 }; if (!on) asks = []; if (on) turn = null; changed(); },
    };
  }

  function close(sayBye) {
    if (pc) {
      if (sayBye && pcFor) send({ k: 'scr', from: me.id, to: pcFor, bye: 1 });
      try { pc.close(); } catch {}
    }
    pc = null; pcFor = ''; pending = []; stream = null; state = live ? 'waiting' : 'idle';
    changed();
  }

  function ask() {
    if (!live || live.id === me.id || mine.on) return;
    if (pc && ['connected', 'connecting', 'new'].includes(pc.connectionState) && pcFor === live.id && Date.now() - askedAt < 12000) return;
    if (Date.now() - askedAt < 4000) return;
    askedAt = Date.now();
    if (pc && pc.connectionState !== 'connected') close(false);
    if (pc && pc.connectionState === 'connected') return;
    state = 'joining'; changed();
    send({ k: 'scr', from: me.id, to: live.id, hi: 1 });
  }

  async function onOffer(from, desc) {
    if (!live || from !== live.id) return;
    if (pc) { try { pc.close(); } catch {} }
    pc = new RTCPeerConnection({ iceServers: ice });
    pcFor = from; pending = [];
    const mine_pc = pc;
    pc.onicecandidate = (e) => e.candidate && send({ k: 'scr', from: me.id, to: from, cand: e.candidate.toJSON() });
    pc.ontrack = (e) => {
      if (mine_pc !== pc) return;
      if (!stream) stream = new MediaStream();
      if (!stream.getTracks().includes(e.track)) stream.addTrack(e.track);
      changed();
    };
    pc.onconnectionstatechange = () => {
      if (mine_pc !== pc) return;
      const s = pc.connectionState;
      if (s === 'connected') state = 'watching';
      else if (s === 'failed' || s === 'closed') { close(false); askedAt = 0; setTimeout(ask, 1500); return; }
      else if (s === 'disconnected') state = 'joining';
      changed();
    };
    await pc.setRemoteDescription(desc);
    // Our mic goes back to the streamer on the audio line they offered.
    const t = pc.getTransceivers().find((x) => x.receiver && x.receiver.track && x.receiver.track.kind === 'audio');
    if (t) { try { t.direction = 'sendrecv'; await t.sender.replaceTrack(micTrack() || null); } catch (e) { console.warn('live mic', e); } }
    const ans = await pc.createAnswer();
    await pc.setLocalDescription(ans);
    send({ k: 'scr', from: me.id, to: from, desc: pc.localDescription.toJSON() });
    for (const c of pending.splice(0)) { try { await pc.addIceCandidate(c); } catch {} }
  }

  async function handle(m) {
    if (m.k === 'live') {
      if (!m.from || m.from === me.id) return;
      if (m.on) {
        const was = live && live.id;
        live = { id: m.from, name: String(m.name || '').slice(0, 24), n: +m.n || 0, at: Date.now() };
        if (was !== live.id) { close(true); state = 'waiting'; askedAt = 0; }
        ask();
      } else if (live && live.id === m.from) { live = null; close(false); }
      changed();
      return;
    }
    if (m.k === 'remote') {
      if (!m.from || m.from === me.id) return;
      if (m.ask && m.to === me.id && mine.on) {
        asks = asks.filter((a) => a.id !== m.from).concat({ id: m.from, name: String(m.name || '').slice(0, 24), at: Date.now() }).slice(-4);
      } else if (m.pass) {
        asks = [];
        if (m.to === me.id) { turn = { from: m.from, name: live && live.id === m.from ? live.name : '', at: Date.now() }; askedAt2 = 0; }
        else if (asked()) askedAt2 = 0;
      } else if (m.no && m.to === me.id) askedAt2 = 0;
      changed();
      return;
    }
    if (m.k !== 'scr' || m.to !== me.id) return;
    if (m.full) { state = 'full'; changed(); return; }
    if (m.desc && m.desc.type === 'offer') return onOffer(m.from, m.desc);
    if (m.cand && pc && m.from === pcFor) {
      if (pc.remoteDescription) { try { await pc.addIceCandidate(m.cand); } catch {} }
      else pending.push(m.cand);
    }
  }

  // Drop a stream whose heartbeats stopped (their app closed or their phone lost signal).
  const timer = setInterval(() => {
    if (live && Date.now() - live.at > STALE) { live = null; close(false); }
    else if (live && state !== 'watching') ask();
    const stuck = !!live && state !== 'watching' && state !== 'full';
    if (!stuck) waitSince = 0; else if (!waitSince) waitSince = Date.now();
    const nowSlow = stuck && Date.now() - waitSince > 15000;
    if (nowSlow !== slow) { slow = nowSlow; changed(); }
    const fresh = asks.filter((a) => Date.now() - a.at < 60000);
    if (fresh.length !== asks.length) { asks = fresh; changed(); }
    if (turn && Date.now() - turn.at > 90000) { turn = null; changed(); }
  }, 2000);

  return {
    handle: (m) => handle(m).catch((e) => console.warn('live', e)),
    get live() { return live; },
    get state() { return state; },
    get stream() { return stream; },
    get mine() { return { ...mine }; },
    native: !!native,
    // Viewer turned their voice on or off: swap the track without asking the streamer again.
    refreshMic() {
      if (!pc) return;
      const t = pc.getTransceivers().find((x) => x.receiver && x.receiver.track && x.receiver.track.kind === 'audio');
      if (t) t.sender.replaceTrack(micTrack() || null).catch(() => {});
    },
    goLive(room) {
      if (!native) return false;
      native.goLive(JSON.stringify({ room, id: me.id, name: me.name }));
      return true;
    },
    stop() { if (native) native.stopLive(); },
    // Ask whoever is live for the remote. Returns false when there's nobody to ask.
    askRemote() {
      if (!live || live.id === me.id || mine.on) return false;
      if (asked()) return true;
      askedAt2 = Date.now();
      send({ k: 'remote', ask: 1, from: me.id, name: me.name, to: live.id });
      changed();
      return true;
    },
    // The person who is live hands the remote to a friend and stops their own stream.
    passRemote(id) {
      if (!id) return;
      send({ k: 'remote', pass: 1, from: me.id, to: id });
      asks = []; changed();
      if (native) native.stopLive();
    },
    declineRemote(id) { send({ k: 'remote', no: 1, from: me.id, to: id }); asks = asks.filter((a) => a.id !== id); changed(); },
    clearTurn() { turn = null; changed(); },
    openApp(app) { if (native && native.openApp) native.openApp(app || 'instagram'); },
    setMic(on) { if (native && native.setMic) native.setMic(!!on); },
    leave() { close(true); },
    destroy() { clearInterval(timer); close(true); },
  };
}
