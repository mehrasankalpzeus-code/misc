// Voice chat: a WebRTC mesh. Signalling goes through the room transport as
// { k:'rtc', to, from, desc?, cand? } and voice membership as { k:'voice', from, on }.
// The member with the smaller id makes the offer, so each pair negotiates once.

import { CONFIG } from './config.js';

export function createVoice({ send, me, onChange = () => {} }) {
  const peers = new Map();      // id -> { pc, audio, pendingCands: [] }
  const hushed = new Set();     // ids this person muted for themselves
  const inVoice = new Set();    // ids of others who have voice on
  let stream = null, muted = false;
  const ice = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, ...(CONFIG.turnServers || [])];

  const state = () => ({ on: !!stream, muted, peers: [...peers.entries()].map(([id, p]) => ({ id, state: p.pc.connectionState })) , others: [...inVoice] });
  const changed = () => onChange(state());

  function peer(id) {
    if (peers.has(id)) return peers.get(id);
    const pc = new RTCPeerConnection({ iceServers: ice });
    const audio = new Audio();
    audio.autoplay = true; audio.playsInline = true; audio.muted = hushed.has(id);
    const p = { pc, audio, pendingCands: [] };
    peers.set(id, p);
    if (stream) stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => e.candidate && send({ k: 'rtc', to: id, from: me.id, cand: e.candidate.toJSON() });
    pc.ontrack = (e) => { audio.srcObject = e.streams[0]; audio.play().catch(() => {}); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') { drop(id); setTimeout(() => maybeConnect(id), 1500); }
      else if (pc.connectionState === 'closed') drop(id);
      changed();
    };
    return p;
  }

  function drop(id) {
    const p = peers.get(id);
    if (!p) return;
    try { p.pc.close(); } catch {}
    p.audio.srcObject = null;
    peers.delete(id);
    changed();
  }

  async function call(id) {
    const p = peer(id);
    const offer = await p.pc.createOffer();
    await p.pc.setLocalDescription(offer);
    send({ k: 'rtc', to: id, from: me.id, desc: p.pc.localDescription.toJSON() });
  }

  function maybeConnect(id) {
    if (!stream || !inVoice.has(id) || peers.has(id)) return;
    if (me.id < id) call(id);
  }

  return {
    get on() { return !!stream; },
    get muted() { return muted; },
    get track() { return stream ? stream.getAudioTracks()[0] || null : null; },
    state,
    async join() {
      if (stream) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      send({ k: 'voice', from: me.id, on: true });
      inVoice.forEach(maybeConnect);
      changed();
    },
    leave() {
      if (!stream) return;
      send({ k: 'voice', from: me.id, on: false });
      [...peers.keys()].forEach(drop);
      stream.getTracks().forEach((t) => t.stop());
      stream = null; muted = false;
      changed();
    },
    // Mute one person for me only (moderation).
    hush(id, on) { on ? hushed.add(id) : hushed.delete(id); const p = peers.get(id); if (p) p.audio.muted = on; },
    setMuted(m) {
      muted = m;
      if (stream) stream.getAudioTracks().forEach((t) => (t.enabled = !m));
      changed();
    },
    // Call with every message the room delivers.
    async handle(m) {
      if (m.k === 'voice') {
        if (m.on) { inVoice.add(m.from); if (stream) { if (!m.reply) send({ k: 'voice', from: me.id, on: true, reply: true }); maybeConnect(m.from); } }
        else { inVoice.delete(m.from); drop(m.from); }
        changed();
        return;
      }
      if (m.k !== 'rtc' || m.to !== me.id || !stream) return;
      const p = peer(m.from);
      if (m.desc) {
        await p.pc.setRemoteDescription(m.desc);
        for (const c of p.pendingCands.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
        if (m.desc.type === 'offer') {
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          send({ k: 'rtc', to: m.from, from: me.id, desc: p.pc.localDescription.toJSON() });
        }
      } else if (m.cand) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(m.cand).catch(() => {});
        else p.pendingCands.push(m.cand);
      }
    },
    // Call when presence changes, so peers who left are dropped.
    prune(ids) {
      for (const id of [...inVoice]) if (!ids.includes(id)) inVoice.delete(id);
      for (const id of [...peers.keys()]) if (!ids.includes(id)) drop(id);
      changed();
    },
  };
}
