# Putting the phone app in the stores

What only the account owner can do, in order. Everything in the repo is ready: build settings (`apps/mobile/eas.json`),
permission texts, privacy manifest, icons, links to help, privacy, terms and account deletion.

## 1. Accounts

| Account | Cost | Good to know |
|---|---|---|
| [Expo](https://expo.dev/signup) | Free to start | Builds the app in the cloud and passes notifications on |
| [Apple Developer](https://developer.apple.com/programs/enroll/) | $99 a year | As a company you need a D-U-N-S number |
| [Google Play](https://play.google.com/console/signup) | $25 once | A **personal** account made after 13 November 2023 must first run a closed test: [12 testers for 14 days](https://support.google.com/googleplay/android-developer/answer/14151465). Guides say company accounts don't; check when you sign up |

Start with Apple and Google: they can take days to approve an account.

## 2. Connect the project (once)

```sh
pnpm install
cd apps/mobile
npx eas-cli@latest login
npx eas-cli@latest init
```

`init` writes a project id into `app.json`. Commit it: without it no phone can get notifications.

## 3. Notifications

- **iPhone:** nothing to prepare. The first build asks to make a push key; say yes.
- **Android:** make a project in the [Firebase console](https://console.firebase.google.com) and add an Android app
  with the id `pro.operium.relay`.
  1. Download `google-services.json` into `apps/mobile`, add `"googleServicesFile": "./google-services.json"` under
     `android` in `app.json`, and commit both. This file isn't secret; it's inside every copy of the app.
  2. Settings > Service accounts > Generate new private key. **This one is secret: never commit it.** Give it to
     Expo with `npx eas-cli@latest credentials` > Android > production > Google Service Account > Push
     Notifications (FCM V1).

## 4. Try it with your team first

```sh
npx eas-cli@latest build --platform all --profile preview
```

Gives a link to install the app straight on phones (each iPhone has to be registered first:
`npx eas-cli@latest device:create`). Try on a real iPhone and a real Android phone:

- [ ] sign in with a password and with a code
- [ ] a customer's message arrives as a notification with the app closed; pressing it opens the chat
- [ ] reply from the notification
- [ ] send a photo from the library and from the camera, and a PDF
- [ ] record a voice message; it shows as a voice message in WhatsApp
- [ ] a customer calls the business number: with Relay open, closed, and the phone locked; answer, talk both ways,
      speaker, headphones, mute, lock the phone during the call, hang up
- [ ] call a customer from a chat who allowed it
- [ ] turn on the lock in the You tab, leave Relay and come back
- [ ] plan a message for a few minutes later and close Relay
- [ ] set your place in the You tab by standing there, and send it to a customer
- [ ] translate a chat in another language, and a reply
- [ ] share a photo (also one taken as HEIC) and a PDF from other apps to Relay
- [ ] put the widget on the home and the lock screen; close Relay, let a customer write, and see the number change
- [ ] flight mode, then start Relay: the newest chats open
- [ ] play a customer's voice message with the phone on silent; play a video; open a PDF
- [ ] the keyboard never covers the reply box; the glass looks right in light and dark
- [ ] switch to flight mode and back

## 5. Send it to the stores

```sh
npx eas-cli@latest build --platform all --profile production
npx eas-cli@latest submit --platform ios
npx eas-cli@latest submit --platform android
```

iPhone builds land in TestFlight, Android builds in internal testing. From there you press "Submit for review" in
[App Store Connect](https://appstoreconnect.apple.com) and "Promote to production" in the
[Play Console](https://play.google.com/console). Google needs the app made in the Play Console first, and a
[service account key](https://expo.fyi/creating-google-service-account) for `submit`.

For a next version, raise `version` in `app.json`; build numbers go up by themselves.

## 6. Texts to paste

**Name:** Relay may be taken; the name must be free in the App Store. Second choice: `Relay Team Inbox`.

**Subtitle** (App Store, 30 characters): `WhatsApp and email, together`

**Short description** (Google, 80 characters): `Answer your customers on WhatsApp and email, together with your team.`

**Keywords** (App Store, 100 characters): `inbox,customer,support,shared,team,business,messages,email,reply,chat,helpdesk,assign`

**Description:**

> Relay brings your business's WhatsApp and email chats into one inbox your whole team shares.
>
> • See every customer chat, and who is handling it
> • Reply with text, photos, files and voice messages, now or at the time you choose
> • Answer WhatsApp voice calls and call customers who allowed it
> • Read a chat in your own language and answer in theirs
> • Share photos and files to a customer from any app
> • See on your home screen who waits for an answer
> • Get a notification for every message, or only when your team is needed
> • Take over from Mira, the AI agent, whenever you want to
> • Give a chat to a teammate, leave a note only your team sees, and close it when it's done
> • Save time with quick replies
>
> You need a Relay account. Your business sets one up on the Relay website.

**Category:** Business. **Age:** the lowest; answer "no" to everything, except that people can write to each other.

**Links:** privacy `https://relay.operium.pro/privacy`, support `https://relay.operium.pro`, account deletion (Google)
`https://relay.operium.pro/data-deletion`. Open each once before you submit.

**Screenshots:** take them on a real phone, with made-up customers, never real ones. iPhone:
[1320 × 2868](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)
(a Pro Max or Plus). `supportsTablet` is off, so no iPad pictures are needed.

## 7. What the reviewers ask

**Sign-in for the reviewer.** Both stores need an account that works. Make a demo business with a few made-up
chats and a teammate with a **password** (a code by email won't reach them). (The sample data on the
sign-in page is a second way in, if they can't sign in.) Write:

> Relay is a shared customer inbox for businesses. Accounts are made on our website by the business; the app has no
> sign-up and sells nothing. Sign in with the account below. Open a chat to reply, record a voice message (microphone)
> or send a photo (camera, photos). In Contacts, press + and "Import from this phone" to add customers from the
> phone's contacts (contacts). Notifications are optional.
> Background audio is only used to keep a voice call going when the phone is locked: customers call the business on
> WhatsApp, and a team member answers in Relay (press the phone button in a chat to call). Face ID is an optional lock
> in the You tab; the app only learns yes or no from the phone. The location is only asked for when a team member sends
> one (press + in a chat, then Location) or saves where the business is.

If Apple asks to see a call: a short video of one, filmed on a real phone, is the quickest answer.

**Account deletion.** Apple asks it in the app when an app can create accounts. This one can't, but You > Delete your
account explains how anyway.

**What the app collects** (App Privacy at Apple, Data safety at Google). Nothing is used for ads or tracking. All of it
is linked to the person, and used only to make the app work:

| Ask | Answer |
|---|---|
| Name, email address | Yes, the teammate's account |
| Phone number | Yes, the customers' |
| Messages, photos, videos, audio, files | Yes, the chats |
| User and device ids | Yes: the account, and the address notifications go to |
| Contacts on the phone | Yes, only the people somebody picks to import. The phone's other contacts are never sent |
| Precise location | Yes, only when somebody sends where they are, or saves the business's place while there |
| Health, payments, browsing | No |
| Encrypted on the way | Yes |
| Can people ask for deletion | Yes, at the link above |

## 8. Before you submit: the privacy policy

It's in the other repo, `relay-site`. Two things to change there:

- `src/components/site.ts` says the operator is "Relay", with a note that it's a placeholder. Put the real name of the
  business; the stores compare it with the account.
- It doesn't mention the phone app yet. Under "Who we share it with":

  > **Expo, Apple and Google**, to deliver notifications to team members who turn them on in the phone app. A
  > notification holds the contact's name and the start of the message, unless the team member turns that off.

  And under what is collected:

  > **Contacts you import.** In the phone app a team member can pick people from their phone's contacts. We get the
  > name, number and email address of those people only, and keep them as the business's contacts.

  And under "Who we share it with", where the AI providers are:

  > **Translations.** When a team member translates a chat, the messages to translate go to the same AI provider as the AI
  > agent's. Nobody trains on them.

  Check that last sentence against the providers' terms for your own accounts before you publish it.
