# Email channel: plan

Status: proposed, 2026-12-07. Nothing built yet.

## What the user chose (2026-12-07)

- **Provider:** Amazon SES. It handles both receiving and sending. Product emails such as invites stay on Resend for now.
- **Receiving domain:** a subdomain of operium.pro, `in.operium.pro`.
- **First version:**
  - the inbox: read and reply;
  - email broadcasts.
- **Not in the first version:**
  - Mira replying to email;
  - automations on email;
  - Gmail or Outlook sign-in.

## How it works

```
Customer ──email──▶ support@theirshop.com ──forward──▶ lumen-x7k2@in.operium.pro
                                                         │ MX → SES (ap-south-1, Mumbai)
                                                         ▼
                                   SES receipt rule: save raw email to S3 + notify SNS
                                                         ▼
                                   SNS → POST /api/webhooks/ses (signature checked)
                                                         ▼
                        worker: fetch from S3 → parse MIME → message.received → inbox

Team reply ──▶ outbox ──▶ SES SendRawEmail (From: support@theirshop.com, threaded)
                              │ configuration set → SNS → /api/webhooks/ses
                              ▼
                 delivered / bounced / complained / opened → message status
```

### Receiving

- **The business's address:** each email channel gets its own address, `<branch-slug>-<random>@in.operium.pro`. The business forwards its support address to it. Setup is like Zendesk or Freshdesk.
- **AWS setup:**
  - One MX record: `in.operium.pro` → `inbound-smtp.ap-south-1.amazonaws.com`.
  - One SES receipt rule for the whole domain. It saves the email to the S3 bucket `relay-inbound-mail` and notifies the SNS topic `relay-ses-inbound`.
  - SNS sends to our HTTPS endpoint. The API checks the SNS signature, accepts the subscription confirmation, and stores the payload like a Meta webhook.
- **Worker:**
  - Downloads the raw MIME from S3 and parses it with `mailparser`.
  - Takes the reply text with the quoted history cut off, keeps the full HTML, and saves attachments to our storage.
  - Matches the contact by email address, creating the contact if needed.
  - Emits `message.received` with a new `email` content type.
- **Spam:** SES gives spam and virus verdicts. Emails that fail them are dropped or marked as spam, and auto-replies such as out-of-office messages are muted. Loop guard: never auto-answer `Auto-Submitted` mail or our own emails.

### Sending

- **The business's own address.** In the channel's settings the business enters `support@theirshop.com`. Relay creates an SES identity for that domain (Easy DKIM) and shows the three CNAME records, plus an optional custom MAIL FROM. Relay checks the records until they are verified.
- **Before the domain is verified,** replies go out from `lumen-x7k2@in.operium.pro`, with Reply-To set to the same address.
- **Threading.** Replies set `In-Reply-To` and `References` from the customer's last email, use the subject `Re: <subject>`, and get a `Message-ID` that we control, so replies come back into the right conversation.
- **Delivery events.** One SES configuration set sends delivery, bounce, complaint, reject and open events to SNS. They map to the message statuses sent, delivered, read and failed.
  - A hard bounce or complaint puts the address on our suppression list, using the existing per-channel opt-out table.

### Inbox (read and reply)

- **Conversations.** One conversation per contact per email channel, like WhatsApp. Each email shows its subject, so a new subject from the same person is still easy to see.
- **The message card** shows:
  - the subject and from, to and cc;
  - the reply text;
  - "Show full email": the original HTML in a sandboxed iframe, with remote images blocked until clicked;
  - attachments.
- **The composer on an email conversation** has:
  - a subject (filled with `Re: …`);
  - cc;
  - rich text (bold, links, lists);
  - attachments;
  - a signature from the channel settings.
- **No 24-hour window and no templates are needed on email.** The composer is never locked.
- **"New email".** Start an email to a contact who has an address.

### Email broadcasts

- **Content.** The broadcast schema already allows `{ kind: "email", subject, html }`. Adds:
  - a simple email editor (subject, preheader, rich body, button, image);
  - the same `{{contact.name}}` details;
  - a test send to yourself.
- **Audience:** contacts with an email address, minus anyone who unsubscribed or is suppressed.
- **Unsubscribe.** Every broadcast email carries:
  - a `List-Unsubscribe` header with one-click `List-Unsubscribe-Post`, as Gmail and Yahoo require for bulk senders;
  - an unsubscribe link in the footer that leads to a public `/u/<token>` page.
- **Pacing.** Pacing follows the SES send rate, which is `MaxSendRate` from `GetAccount`, instead of WhatsApp tiers. The broadcast auto-pauses when the bounce rate passes 5% or the complaint rate passes 0.1%.
- **Results.** The existing broadcast results page shows sent, delivered, opened, bounced, complained and unsubscribed. "Read" becomes "Opened" for email.

## Build order

1. **Core:**
   - `packages/channels/src/email/`: parse MIME, build raw MIME, SES client, SNS signature check.
   - An `email` adapter registered beside WhatsApp.
   - The `email` content type.
   - Tests on real sample emails from Gmail, Outlook, Apple Mail, forwarded mail and auto-replies.
2. **Connect:**
   - Settings → Channels → Add email. It creates the address, shows the forwarding steps, sends a test email, and shows the domain verification records.
3. **Inbox:** the email card, the email composer, threading, and statuses.
4. **Broadcasts:** the email editor, unsubscribe page and headers, the suppression list, pacing and auto-pause.
5. **Live setup** (user, with my step-by-step notes):
   - AWS: SES in ap-south-1, request production access, the S3 bucket, SNS topics, the receipt rule, and the configuration set.
   - DNS: the MX record for `in.operium.pro`.
   - Server: `.env` keys `AWS_SES_REGION`, `AWS_SES_ACCESS_KEY_ID`, `AWS_SES_SECRET_ACCESS_KEY`, `SES_INBOUND_BUCKET`, `SES_CONFIGURATION_SET` and `EMAIL_INBOUND_DOMAIN`.
6. **Local testing without AWS:** a fake SES. Drop a `.eml` file into a dev route and it flows through the same webhook path.

## Needs from the user

- **An AWS account with SES in Mumbai.** Production access, which takes AWS about a day to review, is needed before emails can reach anyone other than verified addresses.
- **DNS access for operium.pro,** to add the MX record for `in.operium.pro`.
- **An IAM user** limited to SES, S3 (the inbound bucket only) and SNS.
