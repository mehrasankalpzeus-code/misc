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

## Go live: share your own feed

The driver can share their real Instagram, YouTube or TikTok feed instead of picking reels one by one.

- In the room, tap **Go live**. On Android this needs the Duoscroll app (`duoscroll-live.apk`, linked from the Go live sheet). Friends watch in any browser.
- The app asks for the mic (to carry your phone's sound), the bubble over other apps (once), and Android's own "Start sharing" screen. Then it opens Instagram Reels.
- Friends see your screen with sound inside the room, about half a second behind. Their reactions and chat float up from a small bubble over Instagram, and their voice plays on your phone. Tap the mic on the bubble to talk back.
- Instagram allows this for Reels and the feed. It blacks out DMs, view-once photos and vanish mode, so those never get shared. On Android 14 you can choose to share only the Instagram app.
- How: the app uses MediaProjection for the screen, AudioPlaybackCapture for app sound, and WebRTC to send both to up to 8 friends. The room's Supabase channel carries the setup messages.
- The app is built on GitHub Actions (`.github/workflows/duoscroll-android.yml`) and published to the site. `dev/fake-live.html` acts like the app's streamer for tests.

## Making it more than a screen share (plan)

1. **One tap, no setup:** Go live from the room, and friends join by the room link with nothing to install. Done.
2. **The room comes with you:** reactions, chat and friends' voices over Instagram itself, through the bubble. Done.
3. **Pass the remote (done):** a friend watching taps "My turn". The person who is live sees "<name> wants the remote" on the Duoscroll bubble over Instagram (or a notification, or the You are live card in the app) and taps Pass. Their stream stops, the friend gets a "Your turn to drive" sheet, taps Go live, and the room now watches their feed. Asks expire after 60 seconds and an unused turn after 90. A friend in a browser without the app is sent to the app download first.
4. **Moments:** when 3 or more people react to the same few seconds, save a short clip of that moment for the group, with who reacted.
5. **Streaks and nights:** a weekly "scroll night" with the same group, with a streak and the top moments of the night.
6. **Share sheet into the room:** shared reels from Instagram land in the room without leaving the app. Done.

## Install on Android

Open the page in Chrome and tap **Install Duoscroll as an app** on the home screen (or Chrome menu > Install app). It installs as a real app with its own icon, not a browser shortcut, because the site has a manifest and a service worker.

## Run and test locally

```
npm install
npm run dev     # http://localhost:8787/?relay=ws://localhost:8787/relay
npm test        # two phones, then four phones for groups and safety, then a live screen share with a fake streamer
```

URL options: `?relay=ws://…` uses the local relay instead of Supabase, `?local=1` syncs tabs in the same browser, and `?fake=1` uses a stand-in player (for tests).

## Config

`config.js` holds the Supabase project URL and its publishable key (safe to ship in a web page; broadcast only, no tables), plus `turnServers` for voice.

## Open items

- Voice on mobile data may need a TURN server (for example a free Metered or Cloudflare TURN account); add it to `turnServers`.
- A YouTube Data API key would let a vibe pull fresh Shorts instead of the fixed list.
- Go live has been built and tested between browsers and against the real Supabase server, but not yet on a real phone.
- Go live on mobile data may need a TURN server too; without one, friends on some mobile networks may stay on "Joining".
- Going live from an iPhone isn't possible yet (iOS would need a separate app with a broadcast extension).
- Not yet tested against the real YouTube, TikTok and Supabase servers, because the build machine couldn't reach them.
