# Keo Mobile — v1 plan

Agreed 2026-11-27. Nothing here is built yet; building starts only when the owner says go.
Target: Windows desktop + Android launch together in **January 2027**. iOS and macOS come after.
Quality over speed: a feature ships only when it really works end to end.

## Decisions

| Question | Decision |
|---|---|
| Launch | Desktop (Windows) and Android together; iOS + macOS later |
| Chat sync | On by default for signed-in users, stored encrypted in Keo Cloud; a setting turns it off |
| Play account | Personal developer account (needs a 14-day closed test with 12+ testers before going public) |
| Payments | No buying inside the app in v1; plans and top-ups on heykeo.com or the desktop app. The app shows plan, credits and history. Google Play Billing may come later |
| Phone video editor | Android Media3 (native) for preview/export; projects use the same Studio project format as desktop (`src/shared/studio.ts`) |
| Remote feature name | **Keo Remote** (the My PC tab) |
| Stack | React Native + Expo (development builds) + TypeScript; a new `mobile/` folder in this repo |

## Rules that must hold (owner's five, plus the Nov 8 safety design)

1. Keo Remote sends structured task information, never screen streaming or remote mouse/keyboard.
2. Voice gets the same conversation, project and task context as chat.
3. The app is useful when the PC is off: chat and cloud creation keep working; My PC says plainly the PC is unavailable.
4. One account, one credit balance, shared by phone and desktop. The phone never calculates the balance.
5. Built for extensibility: multiple PCs, iOS and later features fit without a rebuild.
6. The PC only connects **out** to Keo Cloud. No open port on the PC.
7. Mobile never bypasses the desktop's permission and approval rules. Full control cannot be turned on from the phone.
8. No secrets in the app binary; tokens in secure storage; every rule enforced in Keo Cloud and on the PC, not in the phone UI.
9. Tests use fake PCs and sandbox data: no real messages, purchases, destructive actions or credit use.

## Policies

- **Instructions while the PC is off:** queued up to 24 h, shown as "Waiting for your PC", then expired with a notification. Anything needing approval asks again when it actually runs.
- **Approvals:** single-use, short-lived (default 10 min), bound to one action, task, user and device. Any change to recipient, content, amount or target needs a new approval. PIN, plus fingerprint/face if the user turns it on.
- **Stop all work:** hold-to-confirm. Cancels queued work, asks running tasks to stop, then reports what stopped and what could not. Never claims an irreversible action was undone.
- **Pause/resume:** not in v1 (the desktop cannot pause today). Cancel and retry only.
- **Progress:** percentages only when the engine really measures them; otherwise stage + latest step.
- **Lock screen:** notifications hide message content by default.

## What exists vs what is new

Exists: Supabase accounts + Google sign-in, Keo Cloud worker (models, credits, plans, Paystack), desktop agent, Studio, approvals on the PC.

New foundations:
1. **Cloud chat storage** — conversations and messages in Supabase (encrypted), server-ordered, unique IDs; the desktop's local database syncs with it.
2. **Relay** — Cloudflare Durable Objects: one per user; the PC and phones connect out over WebSocket; heartbeats, acknowledgements, sequence numbers, catch-up after reconnect.
3. **Tasks and approvals in the cloud** — Task, TaskEvent, ApprovalRequest, MobileDevice, DesktopDevice, FileTransfer, CreativeProject records (per the spec), with push notifications (Firebase Cloud Messaging) for attention-needed events.

## Build order

1. **Foundations** — cloud storage, relay, task/approval records, device list, push. Desktop: connect out, report task events, accept instructions, send approvals via the cloud. Tested with fake PCs.
2. **App shell, Chat, Account, Share to Keo** — design system matching desktop (dark glass, Outfit, Keo face), streaming replies, attachments, sync with desktop, plan/credits/devices view, account deletion.
3. **Keo Remote + Needs You + file transfers** — device dashboard, live task view, instructions, Stop all work, approvals with PIN, activity history, phone↔PC files.
4. **Voice** — push-to-talk and hands-free with interruption, through the existing Keo voice provider; routes PC questions to real task state.
5. **Create** — pictures and AI video first (existing Keo Cloud providers, credit estimate + confirm), then the quick video editor (Media3, Studio format, continue on desktop).
6. **Finishing** — scenarios A–J end to end on a real desktop with safe test projects, security tests (replayed/changed approvals, revoked devices, expired sessions), low-end phone testing, crash reporting, store listing, privacy/data-safety forms, 14-day closed test.

## Definition of done

Scenarios A–J from the owner's spec all pass: mobile conversation, voice conversation, remote website progress, remote instruction, human approval, mobile creation, file transfer, network interruption, device revocation, credit consistency.

## Owner's tasks (before/while building)

- Create the Google Play developer account (personal) — ID verification takes days.
- Line up 12+ Android testers for the closed test.
- Later: Firebase project for push, Expo account, store listing pictures.

## Progress

### Step 1 — Foundations (started 2026-11-27)

Done:
- `src/shared/remoteProtocol.ts`: one message format for phone, PC and cloud, with strict checks on everything a device sends.
- Keo Cloud relay (`cloud/src/remote/`): one Durable Object per account. Device registration (secret kept only as a hash), removal that takes effect at once, a full snapshot on every connect, live events, instructions queued 24 h for an offline PC then expired, approvals bound to step + exact input with a PIN (set only from a PC, PBKDF2, 5 tries then a 15-minute lock), single-use decisions, activity history, alarms for expiry. `wrangler.toml` has the RELAY binding and its migration.
- PC side (`src/main/remote/remoteLink.ts`): connects out with a jittered backoff and heartbeat, reports chat turns and actions with their real stage and latest step, puts approvals on the phone and withdraws them when decided on the PC, runs the phone's instructions through Keo's own agent (ask, cancel a task, stop all work), applies phone decisions only through the task engine's own hash check, never runs an instruction twice (remembered across restarts), forgets itself when removed.
- Settings → Phone (Keo Remote): on/off switch (off by default), approval PIN, device list with Remove.
- Tests: `cloud/test/remote.test.ts` (relay) and `tests/remoteLink.test.ts` (PC + relay + fake phone end to end).

- Chat sync (2026-11-28): Keo Cloud keeps each account's conversations and messages encrypted (AES-GCM, a per-account key derived from the `KEO_SYNC_KEY` secret) in the same relay, with one change order per account (`rev`), newer-edit-wins, deleted chats removed everywhere, a 500 MB cap. The PC notes every change with database triggers (migration 6, existing history queued once), sends finished messages in batches (replies still being written wait), pulls what is new every 30 s or at once when the relay says so, and never sends back what it pulled. Only safe details sync (model, tool summaries, plan steps, attachment names) — never picture bytes, file paths or raw tool results. Switch: Settings → Phone → Chat sync (on by default).

- Push notifications (2026-11-28): through Expo's push service (the phone app is an Expo app; no Google or Apple keys in Keo Cloud). Phones register their Expo token and what they want to hear about (approvals, finished, failed, answers, devices). Lock-screen text is generic unless the phone turned on "show details". A phone that uninstalled Keo is dropped automatically; a removed phone gets nothing. Every new device on the account is announced to the phones.

### Step 2 — The phone app (started 2026-11-28)

Done:
- `mobile/`: Expo SDK 58 app (React Native 0.88, React Navigation 7), Keo's look (black glass, chrome, Outfit), Keo icon and splash, package `com.heykeo.keo`, scheme `keo://`.
- Sign-in with the same Keo account (Supabase; session in secure storage, refreshed before it expires).
- Keo Remote client on the phone (`mobile/src/lib/remoteClient.ts`): connects out, registers the phone once, live state, ask / cancel / stop all, approve with PIN or decline, push registration.
- My PC tab (status, ask your PC's Keo, answers, working on / recently, cancel, Stop all work with a confirm), Needs you tab (approvals with the exact action, details, consequences, PIN; activity history), account sheet (devices, plan link, sign out). Chat and Create say plainly they come next.
- Push set-up (channels per kind, permission, Expo token → relay); tapping a notification opens the right tab.
- Tests: `tests/mobileRemote.test.ts` runs the real phone client and the real PC link through the real relay logic. `expo-doctor` 20/20; the Android bundle builds.

- Chat tab (2026-11-28): the same conversations as the PC (kept in SQLite per account, synced both ways), search, new conversations, Keo's replies streaming in from Keo Cloud (same plan and allowance), Stop, honest endings (stopped / app closed / Keo Cloud's own reason for a refusal), light formatting. When the user asks about the PC or wants it to do something, Keo calls `ask_my_pc`, which asks the PC's own Keo through Keo Remote and waits for its real answer (or says the PC is offline and the request is waiting). Tests: `tests/mobileChat.test.ts`.

- Voice (2026-11-28): the mic button in a chat opens the voice screen (Keo's face, a ring that follows the user's voice). Hold to talk, or hands-free (Keo hears when the user has finished and listens again after answering); tap to interrupt Keo while it speaks. Speech goes to Keo Cloud's listening (WAV on iPhone, AAC on Android — Keo Cloud now accepts AAC) and Keo's reply is spoken with Keo Cloud's voice, in a short spoken style; both are saved in the conversation and sync to the PC. Tests: `tests/mobileVoice.test.ts`.
  - To check live after deploying: that Keo Cloud's listening model accepts Android's AAC recordings (the AI service documents WAV and MP3; AAC is passed through for providers that take it).

- Create tab (2026-11-28): your Studio credits at the top; Picture or design (quick from the plan's picture allowance, or best quality for 30 credits; optional reference photo; shapes Story / Post / Square / Wide); AI video (make the first frame from words for 8 credits or start from your own photo, then film it with Veo 3.1 Fast or Kling 3 Pro, 4–10 s, with or without sound — the exact credit price is confirmed before anything is charged; failures give credits back); results kept on the phone, Save to phone (gallery) and Share; Recent, which also finishes checking videos that were still being made. Prices match the PC's Studio and Keo Cloud (tested). Tests: `tests/mobileCreate.test.ts`.

- Pictures in chat (2026-11-28): add up to four photos (library or camera) to a message; Keo's AI sees the latest three picture messages; only picture names sync, never the phone's file locations. Tests: `tests/mobilePictures.test.ts`.
- Files between phone and PC (2026-11-28): through the account's relay, in 512 KB pieces, checked whole (SHA-256) by Keo Cloud and again by the receiver, up to 25 MB a file and 100 MB waiting per account, deleted from Keo Cloud once received or after 24 hours (and when a device is removed). Phone → PC lands in the PC's Downloads\Keo (never overwriting; a note in the "From your phone" chat says where). PC → phone through Keo's new `phone.send_file` tool (consequential: it always asks first, on the PC or with the PIN on the phone). My PC tab: send a photo, video or document; save, put in the gallery or share what the PC sent. Tests: `cloud/test/remoteFiles.test.ts`, `tests/remoteFiles.test.ts`.

### Step 3 — Ready for people (started 2026-12-23)

Built, not yet tried on a real phone:
- Sign-in: Continue with Google (PKCE; comes back to `keo://signed-in`, which must be in Supabase's Redirect URLs), create an account (signs in by itself once the email is confirmed), forgot password.
- Delete my account, in the app (type DELETE): Keo Cloud stops a paid plan first, then removes published sites, synced chats and devices, and the account (`cloud/src/accountDelete.ts`); the phone then removes its own copy. Public page for Google Play: `https://cloud.heykeo.com/delete-account`.
- A crash screen instead of a blank one; a report is sent only when the user presses Send, with personal details taken out.
- Tests: `tests/mobileAuth.test.ts`, `cloud/test/accountDelete.test.ts`.
- Free trial and invite credits are given once per person, also after deleting the account (`cloud/supabase/017_free_credits_once.sql`, which also repairs invite codes; to be run in Supabase).

- The PC on a call (2026-12-23): "open Chrome on my PC" goes straight to the PC's instant steps (no AI in between; `src/shared/liveCommands.ts` `straightToPc`, `src/main/voice/phoneSteps.ts`); bigger work runs in the background while the call goes on, with short spoken news (result, now and then the PC's real step, approvals; `mobile/src/lib/pcCall.ts`). Sending, paying and deleting still ask: "no" can be said, approving always takes the PIN on the screen. Needs a Keo Cloud deploy, a new PC version and a new phone build. Tests: `tests/mobilePcCall.test.ts`, `tests/remoteLink.test.ts`.
- Create caught up with the PC (2026-12-23): every AI video model of `src/shared/videoModels.ts` (one list and one set of prices for phone, PC and Keo Cloud), Auto with its reason, real or anime, from a first picture, words alone or up to 6 photos, up to 45 s in one take; "Cheap draft first" (Kling 4.5, 480p) that becomes the same clip in 1080p, also from Recent for 14 days. Needs only a new phone build.
- Live progress in My PC (2026-12-23): "Working now" lists every piece of work on the PC (`src/main/remote/liveWork.ts`): Studio exports with their real percentage and time left (frames counted), AI and faceless videos, clones and pictures step by step, Edit DNA, template edits, builds, background jobs and helpers (waiting, working, paused). A percentage only where something is counted. Stop for exports, Edit DNA, jobs and chats; work from before a restart is no longer shown as running. Needs a Keo Cloud deploy, a new PC version and a new phone build. Tests: `tests/liveWork.test.ts`, `tests/remoteLink.test.ts`.
- Share to Keo and the quick video editor (2026-12-23). Share: any app's Share sheet offers Keo (`expo-sharing` in `app.json`, `ShareTo.tsx`, `src/lib/share.ts`): ask about it, use it on the PC, AI video from a photo, edit into a video, or send the file to the PC; only what works for that kind is offered and nothing happens until the user picks. Editor: `src/lib/reel.ts` (the project and all its maths), `src/screens/reel/` (screen, preview), `modules/keo-video` (our own Android module on Media3 1.9.1): trim, cut, order, speed, sound, fill or fit, photos, titles, captions word by word (Keo Cloud's word times; plan voice time), music, 9:16, 1:1, 16:9, undo, up to 10 minutes, made on the phone in 1080p (720p when the phone cannot) with the real percentage. The Kotlin is compiled only by an EAS build: not compiled or run on a phone yet. Not in it: transitions, filters, continuing an edit in Studio on the PC, iPhone. Tests: `tests/mobileReel.test.ts`.
- Calls rebuilt (2026-12-24), phone and PC. Not yet tried in a real call:
  - Voices: a real reading voice for each of Keo's ten voices (`src/shared/voices.ts` names them, `cloud/src/voices.ts` decides the service, with a stand-in when one fails). A chat model is never used to read aloud: it sometimes answered the text instead. Needs a Keo Cloud deploy.
  - Android sound: `mobile/modules/keo-call` puts the microphone and Keo's voice on the phone's call path, so the phone's echo canceller works, with one player for everything Keo says. Without the module (iPhone) the ordinary recorder and player are used.
  - Keo's own words are never taken for the user's: `src/shared/echo.ts`, used by both.
  - A reply that was talked over is stopped at once and can never come back over the next one.
  - Screens: the wave (`WaveView.kt`, `voiceWave.ts`: the same drawing), the clock and the buttons; words only for an approval or a problem. The first call asks which voice to use.
  - Tests: `tests/callEcho.test.ts`, `tests/mobileVoice.test.ts`, `cloud/test/gateway.test.ts`.
- The quick video editor, part 2 (2026-12-24). The Android parts are compiled only by an EAS build; nothing here has run on a phone yet:
  - Styles and Keo's own edit (`src/lib/reelEdit.ts`): ten styles; "Let Keo edit" looks at up to 100 moments of the clips (`Looker.kt`: small numbered sheets for Keo's AI, and brightness, sharpness and change measured on the phone), keeps the best and cuts them on the song's beat. "Talking" picks whole sentences from what is said, without pauses or "um", with captions. When Keo's AI cannot be asked the phone chooses by itself and says so. Another style starts again from the user's own clips.
  - Movement, changes between clips, colours and animated words (`src/lib/reelMotion.ts`): worked out once as lists of numbers over time; the preview and the video maker (`MoveEffect.kt`, `CardsOverlay.kt`, `Keys.kt`) only draw straight lines between them. The preview does not show the glitch's split colours; the finished video does.
  - Eight songs and twelve sound effects made by Keo (`src/lib/reelSounds.ts`, `scripts/make_music.py`, `scripts/encode.ps1`): free to use anywhere. Cut on the beat (Keo's songs exactly, the user's own songs by listening: `src/shared/beats.ts`), quieter under speech, fades out at the end (`Loudness.kt`); effects are mixed on the phone (`EffectsLane.kt`).
  - The preview uses two players in turn, so quick cuts do not stop.
  - Carry on in Studio on the PC: the clips, then a `.keoreel` description (`src/shared/reelProject.ts`, `src/reelToPc.ts`); the PC opens it as a new project (`src/main/studio/phoneReel.ts`). Needs Keo 1.31.0 or later on the PC; the phone says so on an older one.
  - Tests: `tests/mobileReelStyles.test.ts`, `tests/mobileReel.test.ts`.

Not done yet (next):
- An Expo account + project id (needed for push and for building the app), then a test build on a real phone.
- Deploying: the owner runs `npx wrangler deploy` in `cloud/` and adds the `KEO_SYNC_KEY` secret when ready.
