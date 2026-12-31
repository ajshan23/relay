# The phone app

`apps/mobile`: Relay for iPhone and Android, one codebase (Expo SDK 58, React Native, TypeScript). It's for
people who already have a Relay account; signing up, billing and settings stay on the website.

## Where it stands

| Step | What | State |
|---|---|---|
| 1 | Setup: project, icon, colours, sign-in, branch switch, sign out | Done |
| 2 | Inbox: chat list, one chat, text and email replies, live updates, taking over from Mira | Done |
| 3 | Send photos and files, play voice messages and videos, open documents, assign, close, notes, quick replies | Next |
| 4 | Notifications on the phone, with "every new message" as a choice | |
| 5 | App Store and Google Play | |

Until step 3, a voice message shows its length and its transcript (when Relay made one), and a video or
document says to open it on the website. Templates, for a closed reply window, are sent from the website.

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
- **A reply either goes out now or comes back.** Without a signal the app says so and gives the words back; it
  never keeps a message to send later.
- **Signing out** clears the chats, unsent replies and photos kept on the phone.
- **Shared code:** take types and rules from `@relay/core/...` rather than copying them. Import only parts
  that don't need Node (not `storage`, `net` or `sheets`).
- **The server doesn't install or restart for it.** `scripts/auto-deploy.sh` leaves this app out.

## Before the stores

- Apple Developer account ($99 a year) and Google Play account ($25 once).
- The app's permanent id is `pro.operium.relay` (`app.json`). It can't change after the first upload.
- A privacy policy link, and a way to ask for the account to be deleted.
