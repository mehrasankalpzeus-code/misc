# Duoscroll

Doomscroll with a friend, in sync. One person drives the feed: when they swipe, pause or skip, the friend's phone does the same thing at the same second. There's a text chat, quick reactions and optional voice chat.

## How it works

- Open the page, type a name, tap **Start a room**, then tap **Invite** to send the link (or the 6-letter code).
- The driver's phone sends the queue and its playback time every 1.5 s. The friend's phone follows and re-seeks if it drifts more than about 1.4 s.
- The friend taps **Ask to drive**. The driver gets a toast with **Give control**. If the driver leaves, the person who has been in the room longest takes over.
- **Add** takes a YouTube, TikTok or Instagram link and puts it up next for everyone. On Android you can also share a link straight into the installed app.
- Voice is peer to peer (WebRTC). Messages go through Supabase Realtime broadcast, so nothing is stored anywhere.

## What syncs where

| Source | Same reel | Play, pause, time |
| --- | --- | --- |
| YouTube Shorts | yes | yes |
| TikTok | yes | yes |
| Instagram reels | yes | no, each person taps play (Instagram has no player controls for other sites) |

The feed starts with 40 popular Shorts in `seed.js`.

## Install on Android

Open the page in Chrome and tap **Install Duoscroll as an app** on the home screen (or Chrome menu > Install app). It installs as a real app with its own icon, not a browser shortcut, because the site has a manifest and a service worker.

## Run and test locally

```
npm install
npm run dev     # http://localhost:8787/?relay=ws://localhost:8787/relay
npm test        # two phones in headless Chromium, 27 checks
```

URL options: `?relay=ws://…` uses the local relay instead of Supabase, `?local=1` syncs tabs in the same browser, `?fake=1` uses a stand-in player (for tests).

## Config

`config.js` holds the Supabase project URL and its publishable key (safe to ship in a web page; broadcast only, no tables), plus `turnServers` for voice.

## Open items

- Voice on mobile data may need a TURN server (for example a free Metered or Cloudflare TURN account); add it to `turnServers`.
- A YouTube Data API key would let the feed pull fresh Shorts instead of the fixed 40.
- Not yet tested against the real YouTube, TikTok and Supabase servers, because the build machine couldn't reach them.
