# The phone app

`apps/mobile`: Relay for iPhone and Android, one codebase (Expo SDK 58, React Native, TypeScript). It's for
people who already have a Relay account; signing up, billing and settings stay on the website.

## Where it stands

| Step | What | State |
|---|---|---|
| 1 | Setup: project, icon, colours, sign-in, branch switch, sign out | Done |
| 2 | Inbox: chat list, one chat, text and email replies, live updates, taking over from Mira | Done |
| 3 | Notifications: every message or only when the team is needed, quiet hours, per branch | Done |
| 4 | Photos, camera, files and voice messages, both ways; videos and documents open in the app | Done |
| 5 | Finish a chat: assign, close, open again, quick replies, notes with mentions | Done |
| 6 | Better chats: answer one message, reactions, templates, new chats, drafts by the AI agent, snooze, search | Done |
| 7 | Forwarding, starred messages | Done |
| 8 | Contacts: list, customer page, tags, notes, adding, importing from the phone | Done |
| 9 | Today, the first screen: who waits, the AI agent, bookings of the day, broadcasts, looking back | Done |
| 10 | The AI agent: on or off, what she couldn't answer, teaching her | Done |
| 11 | Sending products from the catalogue | Done |
| 12 | A lock with Face ID, a fingerprint or the phone's code | Done |
| 13 | Sending a message later | Done |
| 14 | WhatsApp voice calls: answering and calling | Done; only in the finished app, not in Expo Go |
| 15 | App Store and Google Play | Ready in the repo; the rest needs the owner's accounts: `docs/mobile-app-stores.md` |

Everything was tried in a browser (`pnpm preview`) against a real server. Not yet on a real phone: the glass, the
keyboard, the camera, the microphone, the phone's own contacts, Face ID, real notifications, and the sound of a call
(earpiece, speaker, headphones, with the phone locked).

Next; the server has all of it already, as the website uses it: bookings (adding, moving, cancelling); broadcasts,
automations and reports. Not built anywhere yet: a rating after a chat, payment links, scanning a business card,
blocking a customer. The website doesn't show messages planned on a phone yet. Calls on the iPhone's own call screen,
also with the phone locked, need a VoIP key from Apple (see "Voice calls").

## Try it on your phone

1. Install **Expo Go** from the App Store or Google Play.
2. On the computer, in the repo: `pnpm install`, then `pnpm --filter @relay/mobile start`.
3. Phone and computer on the same Wi-Fi: scan the QR code (iPhone: with the Camera app; Android: inside
   Expo Go). On different networks, add `--tunnel` to the command.

It talks to the live Relay (`https://app.relay.operium.pro`), so you sign in with your own account and see
your own business.

Expo Go runs one SDK version, the newest one Expo has put in the store. If it says the project needs another
version, the app has to be moved to that SDK (`npx expo install expo@latest --fix` in `apps/mobile`).

**Against a Relay on your computer:** run `pnpm dev`, then make `apps/mobile/.env.local` with
`EXPO_PUBLIC_RELAY_URL=http://<your computer's Wi-Fi address>:3200`, put the same address in `WEB_URL` in the
root `.env`, and restart both. Sign-in only works from the address in `WEB_URL`.

**Screens in a browser, no phone:** with the API and realtime running and the web app stopped,
`pnpm --filter @relay/mobile preview`, then open http://localhost:3200.

Checks: `pnpm --filter @relay/mobile typecheck` and `pnpm --filter @relay/mobile test`.

## How it works

- **Sign-in** uses the same `/api/auth` as the web. A phone has no browser cookies, so Better Auth's Expo
  plugin keeps the session in the iOS Keychain or Android Keystore and `src/lib/api.ts` sends it with each
  request. Every `/api` route works as it is.
- **Email and password, or a code by email.** People who joined with Google have no password, so the code is
  their way in. A code never makes an account (`disableSignUp` in `apps/api/src/modules/auth/auth.ts`).
- **No "Sign in with Google" button on purpose:** Apple asks apps that have one to offer another private
  sign-in, such as Sign in with Apple, too.
- **Colours** are the tokens of `packages/ui/src/styles/globals.css`, copied into `src/lib/theme.ts`; a test
  fails when they differ. Chat bubbles are the phone's own: solid purple is what the team wrote, plain is the
  customer, lilac is the AI agent. Same rule as the web: lilac is never used for anything a person did.
- **Glass.** On iOS 26 the tab bar, the Search button, the headers and their menus are the system's own
  (`expo-router/native-tabs` and the native stack), so they are Liquid Glass by themselves: give them no
  background. Our own floating pieces (a chat's header, Mira's bar, the reply box) use `components/glass.tsx`:
  real glass on iOS 26, frosted on older iPhones, a plain raised surface on Android. Never fade glass in or
  out, or anything around it: it stops drawing.
- **A chat** fills the screen and everything else floats over it. Messages from one sender close together are
  one block, with the name once above and the time and ticks once below (`lib/timeline.ts`).
- **`*.web.tsx` files** are only for `pnpm preview`. They imitate the phone's own bars, so judge the glass and
  the headers on an iPhone, never in the browser.
- **The inbox** follows the web's rules: `src/lib/inbox.ts` and `chat-cache.ts` are its `inbox/queries.ts`,
  `live.tsx` its `inbox/live.tsx`, `components/message.tsx` its `message-bubble.tsx`. What the API returns and
  the wording (times, previews, why a message failed) are shared: `@relay/core/inbox-types` and `inbox-format`.
- **Live updates** (`src/lib/live-connection.ts`): one stream from `/api/events` while the app is on screen. It
  closes in the background and goes on from the last event when the app comes back, when the signal returns
  or when the phone changes network. Without it, the inbox is refreshed every 30 seconds.
- **A reply either goes out now or comes back.** Without a signal the app says so and gives the words back; the phone
  never keeps a message to send by itself.
- **Sending later** (`components/later-sheet.tsx`, `planned-bar.tsx`, `lib/planned.ts`): hold Send, or "Send later" in the
  add menu. The server keeps it (`planned_message`, `/api/conversations/:id/planned`) and the worker sends it
  (`apps/worker/src/planned`), so the phone may be off. It has its own table because rows in `message` are read by the AI
  agent as said, counted as sent and sent after two minutes. Only times before WhatsApp's 24 hours end are offered; a
  template or an email can go at any time. Checked again when it's time: what can't go stays in the chat, says why, and
  its writer's phone hears about it.
- **Voice calls** (`lib/call-machine.ts`, `line.ts`, `calls.ts`, `components/calls-layer.tsx`) use the website's `/api/calls`.
  The sound goes straight between the phone and WhatsApp (`react-native-webrtc`); `react-native-incall-manager` does the
  earpiece, the speaker and the screen at the ear. Both are native code, loaded only for a call, so in Expo Go the
  rest works and the call button says what's missing. While Relay is open it rings by itself. Closed, a notification
  rings for up to half a minute (`assets/ring.wav`, push job "call") on the phones of everyone who may answer, and then
  says who did or that it was missed. Not built: the iPhone's own call screen (CallKit), which needs a VoIP key from Apple.
  On an iPhone a call goes on with the phone locked (`UIBackgroundModes: audio`); on Android keep Relay on screen.
- **The lock** (`lib/lock.tsx`, `lock-rules.ts`, `device-lock.ts`) is one phone's own choice, off by default. It covers
  everything, also in the phone's list of open apps. It keeps the screen, not the data: the session is in the phone's
  secure storage either way. A call can be answered without unlocking, as on WhatsApp; Relay itself stays locked.
- **The AI agent** (`app/(app)/agent`, `teach.tsx`, `lib/agent.ts`): turning her on and off, and answering what she
  couldn't. How she's set up stays on the website.
- **Products** (`app/(app)/send-items/[id].tsx`, `lib/catalog.ts`): one goes as a card with its photo, several as a row of
  cards. Several need file storage that gives links (S3, as on the live server).
- **Holding a message** (`components/held-message.tsx`) works like WhatsApp on iOS 26: the message stays in its place,
  the reactions on a piece of glass over it, and reply, copy and save on another under it. A tall message keeps its
  size and the menu lies over it. Everything grows and shrinks; nothing fades, because of the glass.
- **Pulling a message** (`components/swipe-row.tsx`) to the right answers it.
- **Today** (`app/(app)/(tabs)/(today)`, `lib/today.ts`) is the first tab and the app's "/"; the chats are at "/chats".
  It's the website's: `/api/today` and `/api/today/digest`. It refreshes with the live updates and once a minute, as
  waiting times grow. The words for numbers and times are shared: `@relay/core/numbers`.
- **Contacts** (`app/(app)/(tabs)/contacts`, `contact/[id].tsx`, `edit-contact.tsx`, `lib/contacts.ts`) are the
  website's: one branch's people with their tags, the business's own fields and notes, through `/api/contacts`. In a chat
  the customer's picture opens their page.
- **Importing from the phone** (`import-contacts.tsx`, `lib/phone-contacts.ts`, `lib/phone-people.ts`) reads the phone's
  contacts on the phone and sends only who is picked, as a spreadsheet through the import the website has. That one
  matches by number, so nobody is there twice. Who is in Relay already is in a list of their own: the phone gets the
  branch's numbers (`GET /api/contacts/known`) and compares them itself. Numbers without a country code are read as the country of the branch's
  own number, which can be changed. The app never writes to the phone's contacts, and doesn't keep them.
- **Forwarding** (`app/(app)/forward.tsx`, `lib/forward.ts`) sends a message on to up to five chats. Its files aren't
  loaded to the phone: `POST /api/uploads/copy` makes them ready for the other chat, and checks that it takes them
  before anything goes out. A chat past WhatsApp's 24 hours can't be picked. Notes never go on, and the server
  refuses them too. `message.forwarded` marks them for the team, and what customers forwarded on WhatsApp.
- **Stars** (`app/(app)/starred.tsx`, `lib/stars.ts`) are the whole team's: `message.starred`, set through `/api/stars` by
  whoever may write notes in the chat, and teammates see it at once. The list is in the You tab, and for one chat behind
  its name. Pressing one loads the chat back to it, as searching does. So in a chat, swiping back starts at the edge of the screen (`fullScreenGestureEnabled: false`).
  Who may do what follows the website: reactions and answers need an open reply window, and not on email.
- **Templates** (`app/(app)/template/[id].tsx`, `lib/templates.ts`) show only what's approved for the chat's channel,
  drawn by the same component as in the chat. Writing and publishing them stays on the website.
- **A draft by the AI agent** lands in the reply box and is never sent by itself. It uses one AI credit.
- **Files.** `lib/files.ts` is the only place that touches them. Photos and files go up as soon as they're picked
  and are sent with the message; a chat message carries one file, so three photos are three messages, the words
  with the first. A customer's file is asked for with `GET /api/attachments/:id?link=1`: it answers with a short
  link at the storage provider, or null for "from Relay itself". The session never goes to the storage provider.
- **Voice messages.** WhatsApp's are Ogg/Opus, which iPhones don't play in an app. `?play=1` gives an AAC copy that
  the server makes with ffmpeg the first time and keeps next to the original (`playableKey` in `@relay/db`). What
  the app records is turned into WhatsApp's format by the server, like on the website.
- **Notifications.** Each phone has a row in `push_device` with its own choices. The worker's "push" queue
  (`apps/worker/src/push`) decides who hears about a message and sends it through Expo's push service, which
  passes it to Apple or Google. So the words of a message go through them, unless "Show what they wrote" is off on
  that phone. Told: people who may see the chat, only its assignee when it has one, and not whoever has it open
  on a computer. Replying from a notification opens the app: iOS drops an answer to an app that was closed.
- **Signing out** clears the chats, unsent replies, photos and files kept on the phone, and its notifications.
- **Shared code:** take types and rules from `@relay/core/...` rather than copying them. Import only parts
  that don't need Node (not `storage`, `net` or `sheets`).
- **The server doesn't install or restart for it.** `scripts/auto-deploy.sh` leaves this app out.

## Before the stores

`docs/mobile-app-stores.md` has every step and the texts to paste. The app's permanent id is `pro.operium.relay`
(`app.json`); it can't change after the first upload. `test/app-config.test.ts` checks which permissions the finished
app asks for: plugins can take them away from each other, and an iPhone closes an app that uses the microphone
without having said why.
