# Duoscroll

Doomscroll with your friends, in sync. Up to 12 people share one feed: when the driver swipes, pauses or skips, everyone's phone does the same thing at the same second. There's text chat, reactions, voice chat, like combos, a battle mode with a podium, and open parties anyone can join.

## How it works

- Open the page, type a name, tap **Start a room**, then tap **Invite** to send the link (or the 6-letter code).
- The driver's phone sends the queue and its playback time every 1.5 s. The friend's phone follows and re-seeks if it drifts more than about 1.4 s.
- The friend taps **Ask to drive**. The driver gets a toast with **Give control**. If the driver leaves, the person who has been in the room longest takes over.
- **Add** takes a YouTube, TikTok or Instagram link and puts it up next for everyone. On Android you can also share a link straight into the installed app.
- Voice is peer to peer (WebRTC). Messages go through Supabase Realtime broadcast, so nothing is stored anywhere.

## Modes (trophy button, host picks)

- **Free scroll:** anyone can ask to drive. Bringing a reel that others like earns points (10 per like, doubled on a combo).
- **Party:** the host is the DJ. Their links (or links shared into the app from YouTube or TikTok) play right away for everyone. Other people's links go to the DJ as suggestions.
- **Battle:** everyone drops their best reel (or taps Surprise me). All picks play without names, 30 s each, and people like the ones they love. Each like from someone else is 100 points, plus 50 if the whole group liked it. Results after each round, a podium at the end. 1, 3 or 5 rounds.

## Likes and combos

Double tap or tap the heart. When two people like the same reel it pops a Double combo, then Triple, Quad, Mega, and Squad combo when everyone liked it. Squad combos in a row build a streak.

## Open parties

Pick **Open party** before starting a room. It shows up under Live parties on everyone's home screen while the host is in it, and anyone can join (12 people max). Safety for strangers:

- Voice is off until the host turns it on.
- Chat has a 2 s slow mode, a 200 character limit, and links are hidden.
- Anyone can **Mute** a person (hides their chat, reactions and voice on your phone only) or **Report** them (mutes them and tells the host). Two reports remove that person.
- The host can **Remove** anyone, and they can't rejoin from the same phone.
- If the host leaves, the person who's been there longest becomes host.

Limits: removal is enforced in the app, so a determined person could rejoin with a fresh browser. Reports go to the host only, there's no moderation team and no word filter. Supabase's free tier caps live connections and messages.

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
npm test        # two phones (27 checks), then four phones for groups, modes and safety (51 checks)
```

URL options: `?relay=ws://…` uses the local relay instead of Supabase, `?local=1` syncs tabs in the same browser, `?fake=1` uses a stand-in player, `?fast=1` shortens battle timers (both for tests).

## Config

`config.js` holds the Supabase project URL and its publishable key (safe to ship in a web page; broadcast only, no tables), plus `turnServers` for voice.

## Open items

- Voice on mobile data may need a TURN server (for example a free Metered or Cloudflare TURN account); add it to `turnServers`.
- A YouTube Data API key would let the feed pull fresh Shorts instead of the fixed 40.
- Not yet tested against the real YouTube, TikTok and Supabase servers, because the build machine couldn't reach them.
