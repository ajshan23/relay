import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createSign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { emailAdapter } from "../src/email/adapter";
import {
  cleanMessageId,
  inboundLocalPart,
  messageIdList,
  normalizeEmail,
  sesMessageIdOf,
} from "../src/email/address";
import {
  emailMediaId,
  parseEmailMediaId,
  parseRawEmail,
  parseSesWebhook,
  rawEmailAttachment,
  type SesReceivedPayload,
} from "../src/email/parse";
import { htmlToText, replyPart, textToHtml } from "../src/email/reply";
import { agentMayAnswer, replyEmail, senderChecked } from "../src/email/reply-email";
import { composeRawEmail, createSesClient } from "../src/email/ses";
import {
  checkSnsMessage,
  isSnsCertUrl,
  type SnsMessage,
  sesWebhookRecord,
  snsStringToSign,
  snsTopics,
  verifySnsMessage,
} from "../src/email/sns";
import type { EmailContent } from "../src/types";

const crlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

const gmailReply = crlf(`From: Asha Menon <Asha.Menon@gmail.com>
To: support@lumen.test
Subject: Re: Your appointment
Date: Mon, 7 Dec 2026 10:15:00 +0530
Message-ID: <CAJx123@mail.gmail.com>
In-Reply-To: <0109018abc-1111-2222@ap-south-1.amazonses.com>
References: <first@lumen.test> <0109018abc-1111-2222@ap-south-1.amazonses.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="b1"

--b1
Content-Type: multipart/alternative; boundary="b2"

--b2
Content-Type: text/plain; charset="UTF-8"

Can we move it to Thursday at 4?

Thanks,
Asha

On Sun, 6 Dec 2026 at 18:02, Lumen Clinics <support@lumen.test> wrote:
> Your appointment is on Wednesday at 11.
> See you then.

--b2
Content-Type: text/html; charset="UTF-8"

<div dir="ltr">Can we move it to Thursday at 4?<br><br>Thanks,<br>Asha</div><blockquote>Your appointment is on Wednesday at 11.</blockquote>

--b2--

--b1
Content-Type: application/pdf; name="report.pdf"
Content-Disposition: attachment; filename="report.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJcfsj6IK
--b1--
`);

const outlookReply = crlf(`From: "Ravi K" <ravi@contoso.com>
To: lumen-ab12cd@in.operium.pro
Subject: RE: Invoice
Message-ID: <AM0PR01@outlook.com>
Content-Type: text/plain; charset="utf-8"

Please send the invoice again.

Regards
Ravi

From: Lumen Clinics <support@lumen.test>
Sent: Monday, December 7, 2026 9:00 AM
To: Ravi K <ravi@contoso.com>
Subject: Invoice

Here is your invoice.
`);

const outOfOffice = crlf(`From: Sam <sam@example.com>
To: lumen-ab12cd@in.operium.pro
Subject: Automatic reply: Invoice
Auto-Submitted: auto-replied
Message-ID: <ooo1@example.com>
Content-Type: text/plain

I'm away until Monday.
`);

describe("email addresses", () => {
  it("keeps addresses in one form", () => {
    assert.equal(normalizeEmail(" <Asha.Menon@Gmail.com> "), "asha.menon@gmail.com");
    assert.equal(normalizeEmail("not an email"), null);
    assert.equal(normalizeEmail("a@b"), null);
  });
  it("reads message ids and finds our SES id in a reply", () => {
    assert.equal(cleanMessageId(" <abc@x.com> "), "abc@x.com");
    assert.deepEqual(messageIdList("<a@x> <b@y>"), ["a@x", "b@y"]);
    assert.equal(sesMessageIdOf("0109018abc@ap-south-1.amazonses.com"), "0109018abc");
    assert.equal(sesMessageIdOf("0109018abc@email.amazonses.com"), "0109018abc");
    assert.equal(sesMessageIdOf("CAJx@mail.gmail.com"), "CAJx@mail.gmail.com");
  });
  it("makes a readable, unique channel address", () => {
    const a = inboundLocalPart("Lumen Clinics — Marina");
    assert.match(a, /^lumen-clinics-marina-[a-z0-9]{6}$/);
    assert.notEqual(a, inboundLocalPart("Lumen Clinics — Marina"));
  });
});

describe("reply text", () => {
  it("cuts the Gmail quote", () => {
    assert.equal(
      replyPart("Thursday works.\n\nOn Sun, 6 Dec 2026 at 18:02, Lumen <a@b.c> wrote:\n> old"),
      "Thursday works.",
    );
  });
  it("cuts an 'On … wrote:' line that wrapped onto two lines", () => {
    assert.equal(
      replyPart("Yes.\n\nOn Sun, 6 Dec 2026 at 18:02, Lumen Clinics\n<a@b.c> wrote:\n> old"),
      "Yes.",
    );
  });
  it("cuts the Outlook header block but not a sentence that starts with From:", () => {
    assert.equal(replyPart("Ok\n\nFrom: Lumen <a@b.c>\nSent: Monday\nTo: me\nSubject: x\n\nold"), "Ok");
    assert.equal(replyPart("From: tomorrow I am free.\nThanks"), "From: tomorrow I am free.\nThanks");
  });
  it("cuts phone sign-offs and the signature separator", () => {
    assert.equal(replyPart("See you\n\nSent from my iPhone"), "See you");
    assert.equal(replyPart("See you\n-- \nAsha Menon\nCEO"), "See you");
  });
  it("keeps the text when everything is a quote", () => {
    assert.equal(replyPart("> only a quote"), "> only a quote");
  });
  it("turns HTML into text", () => {
    assert.equal(
      htmlToText("<p>Hi&nbsp;there</p><ul><li>one</li></ul><style>x{}</style>"),
      "Hi there\n• one",
    );
  });
});

describe("parsing raw emails", () => {
  it("reads a Gmail reply with a file", async () => {
    const e = await parseRawEmail(Buffer.from(gmailReply));
    assert.equal(e.subject, "Re: Your appointment");
    assert.equal(e.text, "Can we move it to Thursday at 4?\n\nThanks,\nAsha");
    assert.match(e.fullText ?? "", /Wednesday at 11/);
    assert.match(e.html ?? "", /Thursday at 4/);
    assert.deepEqual(e.from, { address: "asha.menon@gmail.com", name: "Asha Menon" });
    assert.equal(e.messageId, "CAJx123@mail.gmail.com");
    assert.equal(e.inReplyTo, "0109018abc-1111-2222@ap-south-1.amazonses.com");
    assert.deepEqual(e.references, ["first@lumen.test", "0109018abc-1111-2222@ap-south-1.amazonses.com"]);
    assert.equal(e.automatic, false);
    assert.equal(e.attachments.length, 1);
    assert.equal(e.attachments[0]?.fileName, "report.pdf");
    assert.equal(e.attachments[0]?.mimeType, "application/pdf");
    const file = await rawEmailAttachment(Buffer.from(gmailReply), 0);
    assert.equal(Buffer.from(file.bytes).subarray(0, 8).toString(), "%PDF-1.4");
  });
  it("reads an Outlook reply", async () => {
    const e = await parseRawEmail(Buffer.from(outlookReply));
    assert.equal(e.text, "Please send the invoice again.\n\nRegards\nRavi");
    assert.equal(e.html, null);
  });
  it("marks out-of-office replies as automatic", async () => {
    assert.equal((await parseRawEmail(Buffer.from(outOfOffice))).automatic, true);
  });
  it("round-trips what we send, with threading headers and a file", async () => {
    const raw = await composeRawEmail({
      from: '"Lumen" <support@lumen.test>',
      to: ["asha@gmail.com"],
      cc: ["ravi@contoso.com"],
      subject: "Re: Your appointment",
      html: "<p>Thursday at 4 is booked.</p>",
      text: "Thursday at 4 is booked.",
      inReplyTo: "CAJx123@mail.gmail.com",
      references: ["first@lumen.test", "CAJx123@mail.gmail.com"],
      headers: { "List-Unsubscribe": "<https://x.test/u/1>" },
      attachments: [{ bytes: new TextEncoder().encode("hello"), mimeType: "text/plain", fileName: "a.txt" }],
      messageId: "msg_1@in.operium.pro",
    });
    const e = await parseRawEmail(raw);
    assert.equal(e.inReplyTo, "CAJx123@mail.gmail.com");
    assert.deepEqual(e.references, ["first@lumen.test", "CAJx123@mail.gmail.com"]);
    assert.deepEqual(e.cc, [{ address: "ravi@contoso.com", name: null }]);
    assert.equal(e.messageId, "msg_1@in.operium.pro");
    assert.equal(e.automatic, true); // List-Unsubscribe makes it bulk mail.
    assert.equal(e.attachments[0]?.fileName, "a.txt");
  });
});

describe("SES notifications", () => {
  const where = { bucket: "relay-inbound-mail", key: "inbound/abc" };
  const received = async (raw: string, verdicts: Partial<SesReceivedPayload["receipt"]> = {}) =>
    ({
      notificationType: "Received",
      mail: {
        messageId: "sesin-1",
        timestamp: "2026-12-07T04:45:00.000Z",
        source: "x",
        destination: ["lumen-ab12cd@in.operium.pro"],
      },
      receipt: {
        recipients: ["Lumen-AB12CD@in.operium.pro", "other-zz@in.operium.pro"],
        spamVerdict: { status: "PASS" },
        virusVerdict: { status: "PASS" },
        action: { type: "S3", bucketName: where.bucket, objectKey: where.key },
        ...verdicts,
      },
      parsed: await parseRawEmail(Buffer.from(raw)),
    }) satisfies SesReceivedPayload;

  it("turns a received email into one message per Relay inbox", async () => {
    const events = parseSesWebhook(await received(gmailReply));
    assert.equal(events.length, 2);
    const e = events[0];
    assert.ok(e && e.kind === "message.received");
    assert.equal(e.accountExternalId, "lumen-ab12cd@in.operium.pro");
    assert.equal(e.from.externalId, "asha.menon@gmail.com");
    assert.equal(e.externalId, "CAJx123@mail.gmail.com");
    assert.equal(e.context.replyToExternalId, "0109018abc-1111-2222");
    assert.ok(e.content.type === "email");
    assert.equal(e.content.attachments[0]?.providerMediaId, emailMediaId(where, 0));
  });
  it("drops spam and viruses, and waits for the parsed email", async () => {
    assert.equal(parseSesWebhook(await received(gmailReply, { spamVerdict: { status: "FAIL" } })).length, 0);
    const { parsed: _, ...unprepared } = await received(gmailReply);
    assert.equal(parseSesWebhook(unprepared).length, 0);
  });
  it("reads file ids back", () => {
    assert.deepEqual(parseEmailMediaId("email:bucket/in/a/b#3"), {
      bucket: "bucket",
      key: "in/a/b",
      index: 3,
    });
    assert.equal(parseEmailMediaId("wamid.x"), null);
  });

  const sent = (eventType: string, extra: Record<string, unknown> = {}) => ({
    eventType,
    mail: {
      messageId: "0109018abc",
      timestamp: "2026-12-07T05:00:00.000Z",
      destination: ["asha@gmail.com"],
      tags: { relay_message: ["msg_1"], relay_inbox: ["lumen-ab12cd"], relay_domain: ["in.operium.pro"] },
    },
    ...extra,
  });

  it("maps delivery news to message statuses", () => {
    const [d] = parseSesWebhook(
      sent("Delivery", { delivery: { timestamp: "2026-12-07T05:00:02.000Z", recipients: [] } }),
    );
    assert.ok(d && d.kind === "message.status");
    assert.equal(d.status, "delivered");
    assert.equal(d.ourMessageId, "msg_1");
    assert.equal(d.accountExternalId, "lumen-ab12cd@in.operium.pro");
    const [o] = parseSesWebhook(sent("Open", { open: { timestamp: "2026-12-07T06:00:00.000Z" } }));
    assert.ok(o && o.kind === "message.status" && o.status === "read");
  });
  it("fails a hard bounce and stops sending to the address; ignores a soft one", () => {
    const hard = parseSesWebhook(
      sent("Bounce", {
        bounce: {
          bounceType: "Permanent",
          bounceSubType: "NoEmail",
          timestamp: "2026-12-07T05:00:03.000Z",
          bouncedRecipients: [{ emailAddress: "asha@gmail.com", diagnosticCode: "550 5.1.1 user unknown" }],
        },
      }),
    );
    assert.equal(hard.length, 2);
    assert.ok(hard[0]?.kind === "message.status" && hard[0].status === "failed");
    assert.ok(hard[1]?.kind === "contact.unreachable" && hard[1].reason === "bounced");
    const soft = parseSesWebhook(
      sent("Bounce", {
        bounce: {
          bounceType: "Transient",
          bounceSubType: "MailboxFull",
          timestamp: "x",
          bouncedRecipients: [],
        },
      }),
    );
    assert.equal(soft.length, 0);
  });
  it("records a spam complaint", () => {
    const [c] = parseSesWebhook(
      sent("Complaint", {
        complaint: {
          timestamp: "2026-12-07T07:00:00.000Z",
          complainedRecipients: [{ emailAddress: "Asha@gmail.com" }],
        },
      }),
    );
    assert.ok(
      c?.kind === "contact.unreachable" && c.reason === "complained" && c.externalId === "asha@gmail.com",
    );
  });
  it("ignores emails not sent by an email channel", () => {
    assert.equal(
      parseSesWebhook({ eventType: "Delivery", mail: { messageId: "x", timestamp: "", destination: [] } })
        .length,
      0,
    );
  });
});

describe("which emails the AI agent may answer", () => {
  const email = (from: string, extra: Partial<EmailContent> = {}) =>
    ({
      from: { address: from, name: null },
      automatic: false,
      senderChecked: true,
      ...extra,
    }) as EmailContent;
  it("answers a checked sender, and only drafts when it isn't sure who wrote", () => {
    assert.equal(agentMayAnswer(email("asha@example.com"), "asha@example.com"), "answer");
    assert.equal(
      agentMayAnswer(email("asha@example.com", { senderChecked: false }), "asha@example.com"),
      "draft",
    );
    assert.equal(
      agentMayAnswer(email("asha@example.com", { senderChecked: undefined }), "asha@example.com"),
      "draft",
      "an email from before the check was kept",
    );
    assert.equal(
      agentMayAnswer(email("form@shop.com"), "victim@example.com"),
      "draft",
      "a different Reply-To",
    );
  });
  it("leaves alone what nobody is waiting on", () => {
    assert.equal(agentMayAnswer(email("asha@example.com", { automatic: true }), "asha@example.com"), null);
    for (const a of [
      "no-reply@bank.com",
      "noreply@x.com",
      "donotreply@x.com",
      "forwarding-noreply@google.com",
      "notifications@github.com",
      "bounces+12@mail.x.com",
      "mailer-daemon@x.com",
    ])
      assert.equal(agentMayAnswer(email(a), a), null, a);
    for (const a of ["noreen@x.com", "alerta.garcia@x.com", "reply@x.com", "bounce.house@x.com"])
      assert.notEqual(agentMayAnswer(email(a), a), null, a);
  });
  it("believes a sender only from checks a forger can't pass", () => {
    const from = "asha@shop.com";
    assert.equal(senderChecked({ dmarc: "PASS", spf: "FAIL" }, "x@fwd.com", from), true);
    assert.equal(senderChecked({ dmarc: "FAIL", spf: "PASS" }, "a@shop.com", from), false);
    assert.equal(senderChecked({ dmarc: "GRAY", spf: "PASS" }, "bounce@mail.shop.com", from), true);
    assert.equal(senderChecked({ dmarc: "GRAY", spf: "PASS" }, "a@forger.com", from), false);
    assert.equal(senderChecked({ dmarc: "GRAY", spf: "PASS" }, "a@notshop.com", from), false);
    assert.equal(senderChecked({}, "a@shop.com", from), false);
  });
  it("threads the reply under their email, once 'Re:', with the signature", () => {
    const r = replyEmail({
      last: { subject: "Prices", messageId: "m2", references: ["m1"] },
      to: [{ address: "asha@example.com", name: "Asha" }],
      text: "It's <b>$149</b>.",
      signature: "Mira\nRelay",
    });
    assert.deepEqual([r.subject, r.inReplyTo, r.references], ["Re: Prices", "m2", ["m1", "m2"]]);
    assert.equal(r.text, "It's <b>$149</b>.\n\nMira\nRelay");
    assert.match(String(r.html), /&lt;b&gt;\$149/);
    assert.equal(replyEmail({ last: { subject: "RE: Prices" }, to: [], text: "x" }).subject, "RE: Prices");
  });
});

describe("the sender customers see", () => {
  const sentFrom = async (fromName: string) => {
    let from = "";
    const ses = {
      ...createSesClient({ region: "ap-south-1", inboundDomain: "in.relay.test" }),
      sendRaw: async (input: { from: string }) => {
        from = input.from;
        return { messageId: "m1" };
      },
    };
    await emailAdapter(ses).send(
      {
        externalId: "lumen-abc123@in.relay.test",
        credentials: { accessToken: "" },
        providerMeta: { fromName, fromAddress: "support@lumen.test", domainStatus: "verified" },
      },
      { kind: "direct", phone: null, userId: "asha@example.com" },
      { type: "text", text: "Hi" },
      "msg_1",
    );
    return from;
  };
  it("has the inbox's name, not only its address", async () => {
    assert.equal(await sentFrom("Lumen Clinics"), '"Lumen Clinics" <support@lumen.test>');
    assert.equal(await sentFrom('Lumen "Marina" \\'), '"Lumen Marina" <support@lumen.test>');
  });
  it("keeps a name in any language, in pieces mail programs accept", async () => {
    const name = "عيادات لومن للأسنان والتجميل في دبي مارينا وجميرا";
    const from = await sentFrom(name);
    assert.match(from, /^[\x20-\x7e]+ <support@lumen\.test>$/);
    const words = [...from.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    assert.ok(words.length > 1 && words.every((w) => w[0].length <= 75));
    assert.equal(words.map((w) => Buffer.from(w[1] as string, "base64").toString()).join(""), name);
  });
  it("goes without a name that would make the sender very long", async () => {
    assert.equal(await sentFrom("عيادة ".repeat(40)), "support@lumen.test");
  });
});

describe("email adapter without AWS keys", () => {
  const ses = createSesClient({ region: "ap-south-1", inboundDomain: "in.operium.pro" });
  const adapter = emailAdapter(ses);
  const account = {
    externalId: "lumen-ab12cd@in.operium.pro",
    credentials: { accessToken: "" },
    providerMeta: { inboundAddress: "lumen-ab12cd@in.operium.pro", fromName: "Lumen" },
  };
  it("sends (printed, not sent) and returns an id", async () => {
    const r = await adapter.send(
      account,
      { kind: "direct", phone: null, userId: "asha@gmail.com" },
      { type: "email", subject: "Hi", html: "", text: "Hello" },
      "msg_1",
    );
    assert.match(r.externalId, /^local-/);
  });
  it("refuses a recipient that isn't an email address", async () => {
    await assert.rejects(
      adapter.send(
        account,
        { kind: "direct", phone: "9715", userId: null },
        { type: "text", text: "x" },
        "m",
      ),
    );
  });
  it("makes HTML from plain text, safely", () => {
    assert.equal(
      textToHtml("a<b>\nhttps://x.test/a"),
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">a&lt;b&gt;<br><a href="https://x.test/a">https://x.test/a</a></div>',
    );
  });
});

describe("SNS signatures", () => {
  it("only trusts SNS certificate addresses", () => {
    assert.equal(
      isSnsCertUrl("https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem"),
      true,
    );
    assert.equal(isSnsCertUrl("http://sns.ap-south-1.amazonaws.com/x.pem"), false);
    assert.equal(isSnsCertUrl("https://sns.ap-south-1.amazonaws.com.evil.com/x.pem"), false);
    assert.equal(isSnsCertUrl("https://evil.com/sns.ap-south-1.amazonaws.com/x.pem"), false);
  });

  it("verifies a signed notification and rejects a changed one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sns-"));
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        join(dir, "k.pem"),
        "-out",
        join(dir, "c.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=sns.amazonaws.com",
      ],
      { stdio: "ignore" },
    );
    const key = readFileSync(join(dir, "k.pem"), "utf8");
    const certPem = readFileSync(join(dir, "c.pem"), "utf8");
    const base: SnsMessage = {
      Type: "Notification",
      MessageId: "m-1",
      TopicArn: "arn:aws:sns:ap-south-1:1:relay-ses",
      Message: '{"eventType":"Delivery"}',
      Timestamp: "2026-12-07T05:00:00.000Z",
      SignatureVersion: "2",
      Signature: "",
      SigningCertURL: "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-test.pem",
    };
    const signer = createSign("RSA-SHA256");
    signer.update(snsStringToSign(base));
    const signed = { ...base, Signature: signer.sign(key, "base64") };
    const fetcher = (async () => new Response(certPem)) as unknown as typeof fetch;
    assert.equal(await verifySnsMessage(signed, fetcher), true);
    assert.equal(await verifySnsMessage({ ...signed, Message: '{"eventType":"Bounce"}' }, fetcher), false);
    assert.equal(
      await verifySnsMessage({ ...signed, SigningCertURL: "https://evil.com/x.pem" }, fetcher),
      false,
    );
  });
});

describe("SNS messages, by webhook or by queue", () => {
  const msg = (over: Partial<SnsMessage> = {}): SnsMessage => ({
    Type: "Notification",
    MessageId: "m-9",
    TopicArn: "arn:aws:sns:ap-south-1:1:relay-ses-inbound",
    Message: '{"notificationType":"Received"}',
    Timestamp: "2026-12-08T05:00:00.000Z",
    SignatureVersion: "2",
    Signature: "x",
    SigningCertURL: "https://sns.ap-south-1.amazonaws.com/c.pem",
    ...over,
  });
  const yes = async () => true;
  const topics = snsTopics(
    " arn:aws:sns:ap-south-1:1:relay-ses-inbound , arn:aws:sns:ap-south-1:1:relay-ses-events,",
  );

  it("checks shape, topic and signature, and hands back the SES notification", async () => {
    assert.equal(topics.length, 2);
    assert.deepEqual(await checkSnsMessage({ hello: 1 }, topics, yes), {
      ok: false,
      status: 400,
      reason: "Not an SNS message",
    });
    const other = await checkSnsMessage(msg({ TopicArn: "arn:aws:sns:ap-south-1:2:x" }), topics, yes);
    assert.equal(other.ok ? 0 : other.status, 403);
    const unsigned = await checkSnsMessage(msg(), topics, async () => false);
    assert.equal(unsigned.ok ? 0 : unsigned.status, 401);
    const good = await checkSnsMessage(msg(), topics, yes);
    assert.ok(good.ok);
    assert.deepEqual(good.payload, { notificationType: "Received" });
    // Any signed topic when none are listed; a console test message (plain text) has no payload.
    const typed = await checkSnsMessage(msg({ TopicArn: "arn:any", Message: "hello" }), [], yes);
    assert.ok(typed.ok);
    assert.equal(typed.payload, null);
  });

  it("stores every copy of one SNS message under the same key", () => {
    const a = sesWebhookRecord({ notificationType: "Received" }, "m-9");
    const b = sesWebhookRecord({ notificationType: "Received" }, "m-9");
    assert.deepEqual(a, b);
    assert.equal(a.object, "received");
    assert.notEqual(sesWebhookRecord({ notificationType: "Received" }, "m-10").dedupeKey, a.dedupeKey);
    assert.equal(sesWebhookRecord({ eventType: "Bounce" }, "m-11").object, "event:Bounce");
  });
});

it("broadcast emails: names filled (escaped in HTML), unsubscribe link and headers", async () => {
  const { broadcastEmailContent, fillEmail } = await import("../src/email/broadcast");
  assert.equal(fillEmail("Hi {{first_name|there}}", { name: null, email: null }, false), "Hi there");
  assert.equal(fillEmail("Hi {{ first_name }}", { name: "Asha Menon", email: null }, false), "Hi Asha");
  assert.equal(fillEmail("{{name}}", { name: "<b>Bo</b>", email: null }, true), "&lt;b&gt;Bo&lt;/b&gt;");
  assert.equal(fillEmail("{{unknown}}", { name: "A", email: null }, false), "{{unknown}}");
  const c = broadcastEmailContent({
    subject: "Offer for {{first_name|you}}",
    html: "<p>Hi {{first_name}}</p>",
    contact: { id: "ct_1", name: "Asha Menon", email: "asha@example.test" },
    address: "asha@example.test",
    channelAccountId: "ch_1",
    sender: "Lumen",
    broadcastName: "Dec",
    webUrl: "https://app.test/",
    secret: "s".repeat(40),
    test: true,
  }) as { subject: string; html: string; text: string; headers: Record<string, string>; test?: boolean };
  assert.equal(c.subject, "[Test] Offer for Asha");
  assert.match(c.html, /^<p>Hi Asha<\/p>/);
  assert.match(c.html, /href="https:\/\/app\.test\/u\/[\w-]+\.[\w-]{22}"/);
  assert.match(c.headers["List-Unsubscribe"] ?? "", /^<https:\/\/app\.test\/u\//);
  assert.equal(c.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(c.text, /Unsubscribe/);
  assert.equal(c.test, true);
});

describe("SES clients", () => {
  it("read received emails from AWS S3 even when AWS_ENDPOINT_URL_S3 points file storage elsewhere", async () => {
    const { S3Client, GetObjectCommand } = await import("@aws-sdk/client-s3");
    const { awsClientConfig } = await import("../src/email/ses");
    const before = process.env.AWS_ENDPOINT_URL_S3;
    process.env.AWS_ENDPOINT_URL_S3 = "https://example.storage.neon.invalid";
    try {
      const s3 = new S3Client(
        awsClientConfig({
          region: "ap-south-1",
          accessKeyId: "x",
          secretAccessKey: "y",
          inboundDomain: "in.example.com",
        }),
      );
      let host = "";
      s3.middlewareStack.add(
        () => async (args) => {
          host = (args.request as { hostname: string }).hostname;
          throw new Error("stop");
        },
        { step: "finalizeRequest" },
      );
      await assert.rejects(s3.send(new GetObjectCommand({ Bucket: "relay-inbound-mail", Key: "inbound/a" })));
      assert.equal(host, "relay-inbound-mail.s3.ap-south-1.amazonaws.com");
    } finally {
      if (before === undefined) delete process.env.AWS_ENDPOINT_URL_S3;
      else process.env.AWS_ENDPOINT_URL_S3 = before;
    }
  });
});

describe("SES errors", () => {
  it("names the address SES refused", async () => {
    const { sesError } = await import("../src/email/ses");
    const err = sesError(
      Object.assign(
        new Error(
          "Email address is not verified. The following identities failed the check in region AP-SOUTH-1: someone@gmail.com",
        ),
        { name: "MessageRejected", $metadata: { httpStatusCode: 400 } },
      ),
    );
    assert.match(err.message, /someone@gmail\.com isn't verified/);
  });
});
