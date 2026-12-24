// Room transports. Every transport has the same shape:
//   const t = await openTransport({ room, me })
//   t.send(data)              -> delivers data to every OTHER member
//   t.onMessage(fn(data))     -> called for each message from others
//   t.onPresence(fn(list))    -> called with [{id,name,joinedAt}] of everyone in the room (self included)
//   t.kind                    -> 'supabase' | 'ws' | 'local'
//   t.track(meta)             -> replace what others see for me in presence
//   t.close()
// Pick: ?relay=ws://host:port/relay -> local dev relay; ?local=1 -> same-browser tabs; else Supabase.

import { CONFIG } from './config.js';

function hub() {
  const msg = new Set(), pres = new Set();
  let last = null;
  return {
    onMessage: (f) => msg.add(f),
    onPresence: (f) => { pres.add(f); if (last) f(last); },
    emitMsg: (d) => msg.forEach((f) => { try { f(d); } catch (e) { console.error(e); } }),
    emitPres: (l) => { last = l; return pres.forEach((f) => { try { f(l); } catch (e) { console.error(e); } }); },
  };
}

export async function openTransport({ room, me, listen }) {
  // listen: watch presence without showing up in it (the lobby list on the home screen).
  if (listen) me = { id: 'viewer-' + Math.random().toString(36).slice(2), viewer: true };
  const q = new URLSearchParams(location.search);
  if (q.get('relay')) return wsTransport(q.get('relay'), room, me);
  if (q.get('local') === '1' || !CONFIG.supabaseUrl) return localTransport(room, me);
  return supabaseTransport(room, me);
}

function wsTransport(url, room, me) {
  return new Promise((resolve, reject) => {
    const h = hub();
    const ws = new WebSocket(url);
    let open = false;
    ws.onopen = () => {
      open = true;
      ws.send(JSON.stringify({ type: 'join', room, me }));
      resolve({
        kind: 'ws',
        send: (data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'msg', data })),
        track: (meta) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'track', me: meta })),
        onMessage: h.onMessage, onPresence: h.onPresence,
        close: () => ws.close(),
      });
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'presence') h.emitPres(m.list);
      else if (m.type === 'msg') h.emitMsg(m.data);
    };
    ws.onerror = () => { if (!open) reject(new Error('Could not reach the relay')); };
  });
}

function localTransport(room, me0) {
  let me = me0;
  // Same-browser tabs only. Presence via heartbeats.
  const h = hub();
  const bc = new BroadcastChannel('duoscroll:' + room);
  const seen = new Map([[me.id, { ...me, last: Infinity }]]);
  const push = () => h.emitPres([...seen.values()].map(({ last, ...m }) => m));
  const beat = () => bc.postMessage({ k: 'hb', me });
  bc.onmessage = (e) => {
    const m = e.data;
    if (m.k === 'hb') { const isNew = !seen.has(m.me.id); seen.set(m.me.id, { ...m.me, last: Date.now() }); if (isNew) { beat(); push(); } }
    else if (m.k === 'bye') { seen.delete(m.id); push(); }
    else if (m.k === 'msg') h.emitMsg(m.data);
  };
  const timer = setInterval(() => {
    beat();
    let changed = false;
    for (const [id, m] of seen) if (m.last < Date.now() - 6000) { seen.delete(id); changed = true; }
    if (changed) push();
  }, 2000);
  addEventListener('pagehide', () => bc.postMessage({ k: 'bye', id: me.id }));
  beat(); setTimeout(push, 0);
  return Promise.resolve({
    kind: 'local',
    send: (data) => bc.postMessage({ k: 'msg', data }),
    track: (meta) => { me = meta; seen.set(me.id, { ...me, last: Infinity }); beat(); push(); },
    onMessage: h.onMessage, onPresence: h.onPresence,
    close: () => { bc.postMessage({ k: 'bye', id: me.id }); clearInterval(timer); bc.close(); },
  });
}

function supabaseTransport(room, me0) {
  let me = me0;
  return new Promise((resolve, reject) => {
    const h = hub();
    const sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 25 } },
    });
    const ch = sb.channel('duoscroll-' + room, { config: { broadcast: { self: false }, presence: { key: me.id } } });
    ch.on('broadcast', { event: 'm' }, ({ payload }) => h.emitMsg(payload));
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState();
      h.emitPres(Object.values(st).map((v) => v[0]).filter(Boolean).map(({ presence_ref, ...m }) => m));
    });
    let done = false;
    const t = setTimeout(() => { if (!done) reject(new Error('Live sync took too long to connect')); }, 15000);
    ch.subscribe(async (status) => {
      if (status === 'SUBSCRIBED' && done) {
        // Rejoined after sleep or a network drop: announce ourselves again.
        if (!me.viewer) await ch.track(me);
        h.emitMsg({ k: 'rejoined' });
        ch.send({ type: 'broadcast', event: 'm', payload: { k: 'hello', from: me.id } });
        return;
      }
      if (status === 'SUBSCRIBED' && !done) {
        done = true; clearTimeout(t);
        if (!me.viewer) await ch.track(me);
        resolve({
          kind: 'supabase',
          send: (data) => ch.send({ type: 'broadcast', event: 'm', payload: data }),
          track: (meta) => { me = meta; return ch.track(meta); },
          onMessage: h.onMessage, onPresence: h.onPresence,
          close: () => { ch.unsubscribe(); sb.removeAllChannels(); },
        });
      } else if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') && !done) {
        done = true; clearTimeout(t); reject(new Error('Live sync could not connect (' + status + ')'));
      }
    });
  });
}
