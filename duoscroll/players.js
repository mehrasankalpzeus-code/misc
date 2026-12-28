// One "stage" that plays the current reel. Sources:
//   yt  - YouTube Shorts via the IFrame Player API (play, pause, seek, time: full sync)
//   tt  - TikTok Embed Player v1 via postMessage (play, pause, seek, time: full sync)
//   ig  - Instagram embed iframe (no control API: only which reel is showing syncs)
//   fake- test player that just counts time (?fake=1)
//
// const stage = createStage(el, { fake, onState })
//   stage.load(item, { t, playing })   stage.play()  stage.pause()  stage.seek(t)
//   stage.time() -> seconds or null    stage.playing -> bool   stage.controllable -> bool
//   stage.unmute()
// onState({ playing, ended, blocked, error }) fires on changes coming from the player itself.

export function parseLink(raw) {
  // Apps often share "Check this out https://..." so pull the first link out of the text.
  const found = String(raw || '').match(/https?:\/\/[^\s"'<>]+/);
  const s = (found ? found[0] : String(raw || '')).trim();
  let u;
  try { u = new URL(s.startsWith('http') ? s : 'https://' + s); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  const out = (o) => ({ ...o, url: 'https://' + u.hostname + u.pathname });
  const path = u.pathname;
  let m;
  if (host === 'youtu.be' && (m = path.match(/^\/([\w-]{11})/))) return out({ src: 'yt', vid: m[1] });
  if (host.endsWith('youtube.com')) {
    if ((m = path.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/))) return out({ src: 'yt', vid: m[1] });
    const v = u.searchParams.get('v');
    if (v && /^[\w-]{11}$/.test(v)) return out({ src: 'yt', vid: v });
  }
  if (host.endsWith('tiktok.com') && (m = path.match(/\/(?:video|v|player\/v1)\/(\d{8,25})/))) return out({ src: 'tt', vid: m[1] });
  if (host.endsWith('instagram.com') && (m = path.match(/^\/(?:[\w.]+\/)?(?:reel|reels|p|tv)\/([\w-]{5,20})/))) return out({ src: 'ig', vid: m[1] });
  return null;
}

export function poster(item) {
  if (item.src === 'yt') return `https://i.ytimg.com/vi/${item.vid}/hqdefault.jpg`;
  return '';
}

export function sourceLink(item) {
  if (item.url) return item.url;
  if (item.src === 'yt') return `https://www.youtube.com/shorts/${item.vid}`;
  if (item.src === 'tt') return `https://www.tiktok.com/player/v1/${item.vid}`;
  if (item.src === 'ig') return `https://www.instagram.com/reel/${item.vid}/`;
  return '#';
}

let ytReady;
function loadYT() {
  if (ytReady) return ytReady;
  ytReady = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) return res(window.YT);
    window.onYouTubeIframeAPIReady = () => res(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => rej(new Error('YouTube player could not load'));
    document.head.appendChild(s);
  });
  return ytReady;
}

export function createStage(el, { fake = false, onState = () => {} } = {}) {
  let cur = null;      // current adapter
  let curKey = '';
  const stage = {
    get playing() { return cur ? cur.playing : false; },
    get controllable() { return cur ? cur.controllable : false; },
    get buffering() { return cur ? !!cur.buffering : false; },
    get item() { return cur ? cur.item : null; },
    async load(item, { t = 0, playing = true } = {}) {
      const key = item.src + ':' + item.vid;
      if (key === curKey && cur) { cur.seek(t); playing ? cur.play() : cur.pause(); return; }
      curKey = key;
      const kind = fake ? 'fake' : item.src;
      if (cur && cur.kind === kind && cur.swap) { cur.swap(item, t, playing); return; }
      if (cur) cur.destroy();
      el.innerHTML = '';
      const make = { fake: fakeAdapter, yt: ytAdapter, tt: ttAdapter, ig: igAdapter }[kind];
      cur = make(el, item, t, playing, onState);
    },
    play: () => cur && cur.play(),
    pause: () => cur && cur.pause(),
    seek: (t) => cur && cur.seek(t),
    time: () => (cur ? cur.time() : null),
    duration: () => (cur && cur.duration ? cur.duration() : null),
    unmute: () => cur && cur.unmute && cur.unmute(),
    clear() { if (cur) cur.destroy(); cur = null; curKey = ''; el.innerHTML = ''; },
  };
  return stage;
}

function fakeAdapter(el, item, t, playing, onState) {
  let base = t, start = playing ? performance.now() : null;
  const box = document.createElement('div');
  box.className = 'fake-player';
  el.appendChild(box);
  const a = {
    kind: 'fake', item, controllable: true,
    get playing() { return start !== null; },
    time: () => base + (start !== null ? (performance.now() - start) / 1000 : 0),
    duration: () => 30,
    play() { if (start === null) { start = performance.now(); onState({ playing: true }); } },
    pause() { if (start !== null) { base = a.time(); start = null; onState({ playing: false }); } },
    seek(x) { base = x; if (start !== null) start = performance.now(); },
    swap(it, x, p) { a.item = it; base = x; start = p ? performance.now() : null; render(); },
    destroy() { clearInterval(iv); box.remove(); },
  };
  const render = () => { box.dataset.vid = a.item.vid; box.innerHTML = `<b>${esc(a.item.title || a.item.vid)}</b><span>${a.time().toFixed(1)}s · ${a.playing ? 'playing' : 'paused'}</span>`; };
  const iv = setInterval(() => { if (a.time() >= 30) { a.seek(0); } render(); }, 200);
  render();
  return a;
}

function ytAdapter(el, item, t, playing, onState) {
  const holder = document.createElement('div');
  el.appendChild(holder);
  let player = null, ready = false, isPlaying = false, buffering = false, pending = { item, t, playing };
  const firstVid = item.vid;
  const a = {
    kind: 'yt', item, controllable: true,
    get playing() { return isPlaying; },
    get buffering() { return buffering; },
    time: () => (ready && player.getCurrentTime ? player.getCurrentTime() : pending.t),
    duration: () => (ready && player.getDuration ? player.getDuration() : null),
    play() { pending.playing = true; if (ready) player.playVideo(); },
    pause() { pending.playing = false; if (ready) player.pauseVideo(); },
    seek(x) { pending.t = x; if (ready) player.seekTo(x, true); },
    unmute() { if (ready) { player.unMute(); player.setVolume(100); } },
    swap(it, x, p) {
      a.item = it; pending = { item: it, t: x, playing: p };
      if (!ready) return;
      p ? player.loadVideoById({ videoId: it.vid, startSeconds: x }) : player.cueVideoById({ videoId: it.vid, startSeconds: x });
    },
    destroy() { try { player && player.destroy(); } catch {} holder.remove(); },
  };
  loadYT().then((YT) => {
    player = new YT.Player(holder, {
      videoId: pending.item.vid, width: '100%', height: '100%',
      playerVars: { autoplay: pending.playing ? 1 : 0, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, modestbranding: 1, iv_load_policy: 3, start: Math.floor(pending.t), origin: location.origin },
      events: {
        onReady: () => {
          ready = true;
          if (pending.item.vid !== firstVid) return a.swap(pending.item, pending.t, pending.playing);
          if (pending.t > 0.5) player.seekTo(pending.t, true);
          pending.playing ? player.playVideo() : player.pauseVideo();
        },
        onStateChange: (e) => {
          const st = e.data;
          buffering = st === 3;
          if (st === 1) { isPlaying = true; onState({ playing: true }); }
          else if (st === 2) { isPlaying = false; onState({ playing: false }); }
          else if (st === 0) { isPlaying = false; onState({ ended: true }); }
        },
        onAutoplayBlocked: () => { player.mute(); player.playVideo(); onState({ blocked: true }); },
        onError: (e) => onState({ error: 'This video can\u2019t play here, skipping it', skip: [2, 5, 100, 101, 150, 153].includes(e.data) }),
      },
    });
  }).catch((err) => onState({ error: err.message }));
  return a;
}

function ttAdapter(el, item, t, playing, onState) {
  const f = document.createElement('iframe');
  f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  f.src = `https://www.tiktok.com/player/v1/${item.vid}?autoplay=${playing ? 1 : 0}&loop=1&rel=0&controls=0&progress_bar=0&play_button=0&volume_control=0&fullscreen_button=0&timestamp=0&music_info=1&description=1&native_context_menu=0&closed_caption=0`;
  el.appendChild(f);
  let isPlaying = false, buffering = false, now = t, dur = null, readyP = false, want = { t, playing };
  const post = (type, value) => f.contentWindow && f.contentWindow.postMessage(value === undefined ? { type, 'x-tiktok-player': true } : { type, value, 'x-tiktok-player': true }, '*');
  const onMsg = (e) => {
    if (e.source !== f.contentWindow || !e.data || !e.data['x-tiktok-player']) return;
    const { type, value } = e.data;
    if (type === 'onStateChange') buffering = value === 3;
    if (type === 'onPlayerReady') { readyP = true; if (want.t > 0.5) post('seekTo', want.t); want.playing ? post('play') : post('pause'); }
    else if (type === 'onStateChange') {
      if (value === 1) { isPlaying = true; onState({ playing: true }); }
      else if (value === 2) { isPlaying = false; onState({ playing: false }); }
    } else if (type === 'onCurrentTime' && value) { now = value.currentTime; dur = value.duration; }
    else if (type === 'onPlayerError' && value) {
      if (value.errorCode === 3002) { post('mute'); post('play'); onState({ blocked: true }); }
      else onState({ error: 'This TikTok can\u2019t play here, skipping it', skip: value.errorCode === 1001 });
    }
  };
  addEventListener('message', onMsg);
  return {
    kind: 'tt', item, controllable: true,
    get playing() { return isPlaying; },
    get buffering() { return buffering; },
    time: () => now, duration: () => dur,
    play() { want.playing = true; readyP && post('play'); },
    pause() { want.playing = false; readyP && post('pause'); },
    seek(x) { want.t = x; now = x; readyP && post('seekTo', x); },
    unmute() { post('unMute'); },
    destroy() { removeEventListener('message', onMsg); f.remove(); },
  };
}

function igAdapter(el, item) {
  const f = document.createElement('iframe');
  f.src = `https://www.instagram.com/reel/${item.vid}/embed/`;
  f.allow = 'autoplay; encrypted-media';
  f.className = 'ig';
  el.appendChild(f);
  return {
    kind: 'ig', item, controllable: false, playing: false,
    time: () => null, play() {}, pause() {}, seek() {},
    destroy() { f.remove(); },
  };
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
