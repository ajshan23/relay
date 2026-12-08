# Email channel: setting up Amazon SES

What to do in AWS (and DNS) so Relay's email channel works live. Everything goes in **Asia Pacific
(Mumbai), `ap-south-1`**. Mumbai supports SES *receiving* (it is in AWS's
[email receiving endpoints table](https://docs.aws.amazon.com/general/latest/gr/ses.html)), and every
receiving resource except the S3 bucket must be in the same region as the SES endpoint.

How it fits together:

```
customer ──email──▶ support@theirshop.com ──forward──▶ lumen-x7k2qd@in.operium.pro
                                                         │ MX in.operium.pro → inbound-smtp.ap-south-1
                                                         ▼
                              SES receipt rule ─▶ S3 (raw email) + SNS "relay-ses-inbound"
                                                         │ HTTPS
                                                         ▼
                              https://app.relay.operium.pro/webhooks/ses  (signature checked)

Relay ──SendRawEmail (configuration set "relay")──▶ SES ──▶ customer
             events: Send, Delivery, Bounce, Complaint, Reject, Open, Click
             ──▶ SNS "relay-ses-events" ──▶ the same webhook
```

Until the keys are set, nothing reaches AWS: sends are printed in the worker log and received email only
comes in through the dev route (`POST /webhooks/ses/dev`, not available in production).

---

## 1. SES account: get out of the sandbox

SES console → **Account dashboard** → **Request production access**. In the sandbox SES only sends to
verified addresses, 200 a day, at 1 a second.

- Mail type: **Transactional**. Most of what goes out is replies to customers; the broadcasts are opt-in
  marketing with one-click unsubscribe.
- Website: `https://teamrelay.in`.
- Describe bounces and complaints. Relay records hard bounces and complaints, never emails those
  addresses again, and pauses a broadcast above 5% bounces or 0.1% complaints. Every broadcast has an
  unsubscribe link plus `List-Unsubscribe` and one-click `List-Unsubscribe-Post` headers.

AWS usually answers within a day. The dashboard shows the send rate it grants; Relay reads it (`GetAccount`)
and broadcasts use 80% of it.

## 2. Verify `in.operium.pro` (the Relay addresses send from it)

Until a business verifies its own domain, replies go out **from** its Relay address
(`lumen-x7k2qd@in.operium.pro`), so this domain has to be verified for sending.

SES → **Identities** → **Create identity** → Domain → `in.operium.pro`.

- Easy DKIM, RSA 2048, **Publish DNS records** on.
- **Custom MAIL FROM domain**: `bounce.in.operium.pro`, with "Use default MAIL FROM domain" if the MX
  record fails.

Add the records SES shows to operium.pro's DNS:

| Type  | Name                                | Value                                               |
| ----- | ----------------------------------- | --------------------------------------------------- |
| CNAME | `xxxx._domainkey.in.operium.pro` ×3 | `xxxx.dkim.amazonses.com` (from the console)        |
| MX    | `bounce.in.operium.pro`             | `10 feedback-smtp.ap-south-1.amazonses.com`         |
| TXT   | `bounce.in.operium.pro`             | `"v=spf1 include:amazonses.com ~all"`               |
| TXT   | `_dmarc.in.operium.pro`             | `"v=DMARC1; p=none"` (add `rua=` for reports if wanted) |

Businesses that add their own address in **Settings → Channels → email → Reply from your own address** get
the same kind of records for their domain in that screen. Relay creates their SES identity itself
(`CreateEmailIdentity`), so there's nothing to do in AWS for each business.

## 3. The S3 bucket for received email

S3 → **Create bucket** `relay-inbound-mail` in `ap-south-1`. Keep **Block all public access** on.

- **Lifecycle rule**: expire objects after 30 days. Relay parses each email when it arrives and keeps the
  parsed copy. It reads the raw email again only when someone opens an attachment, so attachments on
  emails older than 30 days stop opening. Use a longer period if that matters more than storage.
- **Bucket policy** so SES can write (replace `ACCOUNT_ID`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowSESPuts",
      "Effect": "Allow",
      "Principal": { "Service": "ses.amazonaws.com" },
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::relay-inbound-mail/*",
      "Condition": {
        "StringEquals": { "AWS:SourceAccount": "ACCOUNT_ID" },
        "StringLike": { "AWS:SourceArn": "arn:aws:ses:ap-south-1:ACCOUNT_ID:receipt-rule-set/*" }
      }
    }
  ]
}
```

## 4. Two SNS topics

SNS → **Create topic** → Standard. Make two topics:

- `relay-ses-inbound`: "an email arrived".
- `relay-ses-events`: delivery news for what Relay sends.

When SES actions are created from the console, SES adds the permission to publish to each topic. If you
create them by script, add a topic access policy allowing `ses.amazonaws.com` to `SNS:Publish`, with
`AWS:SourceAccount` = your account.

Subscribe the webhook to **both** topics: **Create subscription** → Protocol **HTTPS** → Endpoint
`https://app.relay.operium.pro/webhooks/ses`.

- Leave **raw message delivery off**: Relay checks SNS's signature on the full SNS message.
- Relay confirms the subscription by itself, and the API log shows
  `[ses webhook] subscription to arn:… confirmed`. The subscription then shows **Confirmed** in the
  console.
- Put both topic ARNs in `SES_SNS_TOPIC_ARNS` (step 8), so the webhook ignores any other topic, even a
  correctly signed one.

### 4b. A queue behind the webhook, so nothing is lost while the API is down

SNS retries an HTTPS endpoint for only about a minute. If the API is down longer than that (a restart
that hangs, a server problem), the email is in S3 but Relay never hears of it. So both topics also feed
an SQS queue, which keeps messages for 14 days, and the worker reads it (`SES_SQS_QUEUE_URL`, step 8).
Both copies carry the same SNS message id, so whichever arrives second is ignored.

- SQS → **Create queue** → Standard, `relay-ses-notifications-dlq`, retention 14 days.
- Then `relay-ses-notifications`: retention 14 days, visibility timeout 120 s, encryption SSE-SQS,
  **dead-letter queue** `relay-ses-notifications-dlq` after 10 receives.
- Its access policy allows `sns.amazonaws.com` to `sqs:SendMessage` when `aws:SourceArn` is one of the
  two topics.
- On each topic: **Create subscription** → Protocol **Amazon SQS** → the queue, **raw message delivery
  off** (the worker checks SNS's signature too). Same-account SQS subscriptions confirm themselves.
- Cost: the worker's long polling is about 130,000 requests a month, inside SQS's free million.

## 5. Receive `in.operium.pro`

SES → **Email receiving** → **Create rule set** `relay`, then **Set as active**.

Create a rule `in-operium-pro`:

- **Recipient condition**: `in.operium.pro`. That covers every address on the domain.
- **Spam and virus scanning** on. Relay drops emails SES marks as virus or spam FAIL.
- TLS: Optional.
- **Action: Deliver to Amazon S3 bucket**. Bucket `relay-inbound-mail`, object key prefix `inbound/`,
  **SNS topic `relay-ses-inbound`**. This is the S3 action's own topic, not a separate "Publish to SNS"
  action: an SNS action caps emails at 150 KB, while the S3 action stores emails up to 40 MB.

Then the MX record that sends the domain's mail to SES:

| Type | Name             | Value                                       |
| ---- | ---------------- | ------------------------------------------- |
| MX   | `in.operium.pro` | `10 inbound-smtp.ap-south-1.amazonaws.com`  |

The MX goes on `in.operium.pro` only. operium.pro's own mail is untouched.

## 6. Configuration set for delivery news

SES → **Configuration sets** → **Create set** `relay`.

- **Event destinations** → Add → event types **Sends, Deliveries, Hard bounces, Complaints, Rejects,
  Rendering failures, Opens, Clicks** → destination **Amazon SNS** → `relay-ses-events`.
- Opens and clicks: SES adds an open pixel and rewrites links (on its own tracking domain unless you set a
  custom one). Relay shows an open as **Opened** (the "read" status) in the inbox and broadcast results.
  Apple Mail and some others pre-load pictures, so opens run high: treat them as a hint.
- Relay sends every email with this set (`SES_CONFIGURATION_SET`), so there's no need to make it the
  default on identities.

Also: **Account dashboard** → **Suppression list** → keep account-level suppression **on** for bounces
and complaints.

## 7. An IAM user with only what Relay needs

IAM → **Users** → `relay-ses` (no console access) → attach an inline policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "Send",
      "Effect": "Allow",
      "Action": ["ses:SendEmail", "ses:SendRawEmail"],
      "Resource": "*"
    },
    {
      "Sid": "BusinessDomains",
      "Effect": "Allow",
      "Action": [
        "ses:CreateEmailIdentity",
        "ses:GetEmailIdentity",
        "ses:PutEmailIdentityMailFromAttributes",
        "ses:GetAccount"
      ],
      "Resource": "*"
    },
    {
      "Sid": "ReadReceivedMail",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::relay-inbound-mail/inbound/*"
    },
    {
      "Sid": "ReadNotificationQueue",
      "Effect": "Allow",
      "Action": ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"],
      "Resource": "arn:aws:sqs:ap-south-1:ACCOUNT_ID:relay-ses-notifications"
    }
  ]
}
```

Then **Security credentials** → **Create access key** (application running outside AWS). Put the two
values only in the server's `.env`.

## 8. Relay's settings (server `.env`)

```bash
AWS_SES_REGION=ap-south-1
AWS_SES_ACCESS_KEY_ID=…            # from step 7
AWS_SES_SECRET_ACCESS_KEY=…        # from step 7
SES_CONFIGURATION_SET=relay
SES_SNS_TOPIC_ARNS=arn:aws:sns:ap-south-1:ACCOUNT_ID:relay-ses-inbound,arn:aws:sns:ap-south-1:ACCOUNT_ID:relay-ses-events
EMAIL_INBOUND_DOMAIN=in.operium.pro
SES_SQS_QUEUE_URL=https://sqs.ap-south-1.amazonaws.com/ACCOUNT_ID/relay-ses-notifications
```

The worker log shows `ses queue reader ready`, or `ses queue reader off` when the queue URL or the keys
are missing.

Also check that these are already set:

- `CHANNEL_SECRET_KEY`: needed to add an email channel.
- `WEB_URL=https://app.relay.operium.pro`: unsubscribe links point there, and the web app forwards `/u/*`
  to the API.
- `BETTER_AUTH_SECRET`: it also signs unsubscribe links. **Changing it breaks the unsubscribe links in
  emails already sent.**

Restart `relay-api` and `relay-worker`.

## 9. Database

Migration `packages/db/migrations/0045_email_channel.sql` adds `bounced`, `complained` and
`unsubscribed` to the opt-out sources. Apply it to the live database **before** deploying the code.

## 10. Check it end to end

1. **Settings → Channels → Add email** on a test business. Copy the Relay address.
2. From a personal mailbox, send an email straight to that address. It should appear in the inbox within
   seconds, and the channel's settings should show "First email received".
3. Reply from Relay. It should arrive from the Relay address and thread under the original. The message
   should show **Sent**, then **Delivered**, then **Opened** once it's opened with pictures on.
4. Send to `bounce@simulator.amazonses.com` (New conversation → email). It should fail with "Bounced",
   and the contact should be marked unreachable.
5. Send to `complaint@simulator.amazonses.com`. The contact should get a "complained" opt-out.
6. Send an email broadcast to a list holding your own address. Gmail should show its **Unsubscribe**
   button, and the footer link should open the Relay page.

If nothing arrives:

- `dig MX in.operium.pro` should return the inbound-smtp endpoint.
- The rule set must be **active**.
- The SNS subscriptions must be **Confirmed**.
- `SES_SNS_TOPIC_ARNS` must match the topics exactly.
- The API log shows `[ses webhook]` lines for anything it refused.
- The worker log shows `[ses queue] stored …` when the queue delivered something the webhook missed, and
  `[ses queue] receive failed` when it can't read the queue (keys, permissions).
- Messages in `relay-ses-notifications-dlq` failed to store 10 times: look at the worker log, fix, then
  move them back with SQS's **Start DLQ redrive**.
