# Website chat

A chat button for a business's own website. Messages arrive in the same inbox as WhatsApp, Mira can answer
them, and it needs no Meta approval and no phone number. Built 2026-12-29.

## How it works

```
Website page ── <script src="https://app…/chat.js" data-chat="web_…" async>
   │  GET /api/webchat/config/:key          is it on, on this website? colour, side, name
   ▼
Button (shadow root) ── opens ──▶ frame: /chat#web_…            apps/web/src/components/webchat
                                     │ POST /api/webchat/open      looks, visitor's pass, their chat
                                     │ POST /api/webchat/messages  stored as a webhook_event (provider webchat)
                                     ▼
                            worker: channels/ingest.ts, the same path as WhatsApp ──▶ inbox, Mira
Reply ──▶ outbox ──▶ webchat adapter: Redis relay:web:<visitor>
                                     ▼
                     GET /api/events/visitor (live updates process) ──▶ the window loads what's new
```

- **Channel:** `channel_account` with type `webchat`; `external_id` is the public key, `provider_meta` its
  settings (`WebchatSettings` in `packages/core/src/webchat.ts`). No migration was needed.
- **No reply window, no templates, nothing sent first.** A visitor who left finds the reply when they open the
  chat again on the same browser. The team sees "On your website now" or "Left your website".
- **Nothing to set up on the server:** `/api/` and `/api/events` already go to the right programs in nginx.

## Who a visitor is

A random id, signed for that one website chat (`webchat-token.ts`), kept by the visitor's browser in the
website's own storage. It is the only way back into the chat.

**What a visitor types about themselves proves nothing.** So:

- Their contact has `source = 'website'`, and is left out wherever a phone number or email finds a person
  (`detailsAreTheirs` in `packages/db/src/typed-details.ts`). Use it in any new lookup of that kind.
- Mira's own tools don't get their phone number or contact fields, she sees only bookings made in that very
  chat, and she hands over when someone asks about "their" bookings or orders.

## Limits

- **Websites:** the button and the window only open on the listed websites and their subdomains. The browser
  says which website is asking (the `Origin` header, and the origin of `postMessage`), so a page can't lie.
- **Counts** per visitor, address and chat are in `webchatLimits`. When Redis is away, strangers wait.
- **Files:** photos and PDFs up to 10 MB, judged by their first bytes, not their name.
- **What is shown** is picked field by field (`apps/api/src/modules/webchat/view.ts`): notes and new kinds of
  messages stay with the team until someone adds them there.

## Frames

`/chat` is the only page that may open inside other websites. Any rule against framing (`X-Frame-Options`,
`frame-ancestors`) must leave it out.

If a business's website has its own content security policy, it must allow Relay's address in `script-src`,
`connect-src` and `frame-src`.

## Not yet

- Automations on a website chat (they run on WhatsApp numbers).
- Joining a visitor to an existing contact.
- An email to a visitor who left before the reply.

## Tests

`apps/api/test/webchat.test.ts`, `apps/worker/test/webchat.test.ts`, and "Mira in the chat on a business's
website" in `apps/worker/test/agent.test.ts`.
