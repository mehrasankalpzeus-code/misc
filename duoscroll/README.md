# Duoscroll

Doomscroll with your friends, in sync. Up to 12 people share one feed: when the driver swipes, pauses or skips, everyone's phone does the same thing at the same second. There's text chat, reactions, voice chat, like combos, and open parties anyone can join.

## How it works

- Open the page, type a name, tap **Start a room**, then tap **Invite** to send the link (or the 6-letter code).
- The driver's phone sends the queue and its playback time every 1.5 s. The friend's phone follows and re-seeks if it drifts more than about 1.4 s.
- The friend taps **Ask to drive**. The driver gets a toast with **Give control**. If the driver leaves, the person who has been in the room longest takes over.
- **Bring your own feed:** in Instagram, YouTube or TikTok, tap Share on a reel and pick Duoscroll (Android, installed app), or paste the link under **Add**. The driver's shares play right away; anyone else's go up next with "Shared by" their name. In open parties, strangers' links go to the host as suggestions.
- Voice is peer to peer (WebRTC). Messages go through Supabase Realtime broadcast, so nothing is stored anywhere.

## Vibes (sliders button)

Everyone picks a few vibes on the home screen: Funny, Cricket, Edits, Food, Animals, Satisfying. Between shares, the feed comes from the **driver's** vibes, so when control passes, the next reels switch to the new driver's taste. The chip at the top shows which vibes are playing. The picks live in `seed.js` (68 Shorts, many from India).

Why not the driver's real Instagram or YouTube feed? No app can read someone's recommendation feed: Instagram, TikTok and YouTube don't share it, and phone browsers can't screen-share. The one way is a native Android app that screen-shares the driver's phone to the room.

## Likes and combos

Double tap or tap the heart. Little avatars under the heart show who liked the reel. When two people like the same reel it pops a Double combo, then Triple, Quad, Mega, and Squad combo when everyone liked it. Squad combos in a row build a streak. There are no points or battles.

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

The feed between shares comes from the vibe picks in `seed.js`.

## Install on Android

Open the page in Chrome and tap **Install Duoscroll as an app** on the home screen (or Chrome menu > Install app). It installs as a real app with its own icon, not a browser shortcut, because the site has a manifest and a service worker.

## Run and test locally

```
npm install
npm run dev     # http://localhost:8787/?relay=ws://localhost:8787/relay
npm test        # two phones (27 checks), then four phones for groups, vibes, sharing and safety (49 checks)
```

URL options: `?relay=ws://…` uses the local relay instead of Supabase, `?local=1` syncs tabs in the same browser, and `?fake=1` uses a stand-in player (for tests).

## Config

`config.js` holds the Supabase project URL and its publishable key (safe to ship in a web page; broadcast only, no tables), plus `turnServers` for voice.

## Open items

- Voice on mobile data may need a TURN server (for example a free Metered or Cloudflare TURN account); add it to `turnServers`.
- A YouTube Data API key would let a vibe pull fresh Shorts instead of the fixed list.
- Showing the driver's real feed needs a native Android screen-share app (MediaProjection + WebRTC).
- Not yet tested against the real YouTube, TikTok and Supabase servers, because the build machine couldn't reach them.
