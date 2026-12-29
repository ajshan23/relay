import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

/*
 * The email channel on the local drill database: an email SES received (stored in Relay's own storage,
 * as the dev route does) becomes a contact, an always-open conversation and an email message with its
 * file; delivery news moves our email's status; a hard bounce opts the address out.
 */

process.env.DATABASE_URL ??= "postgres://relay:relay@localhost:5544/relay_drill";
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = mkdtempSync(join(tmpdir(), "relay-email-"));

const { createChannelRegistry, LOCAL_MAIL_BUCKET } = await import("@relay/channels");
const { ALWAYS_OPEN, fileStorage } = await import("@relay/core");
const { and, createDb, eq, schema } = await import("@relay/db");
const { createIngest } = await import("../src/channels/ingest");

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const ids = { org: `org_mail_${T}`, branch: `br_mail_${T}`, channel: `ch_mail_${T}` };
const INBOX = `lumen-${T}@in.operium.test`;
const registry = createChannelRegistry({
  meta: { baseUrl: "http://127.0.0.1:9", version: "v23.0", timeoutMs: 1000, appId: "1" },
  ses: { region: "ap-south-1", inboundDomain: "in.operium.test" },
});
/** What the AI agent was told about each email, by its text. */
const heard = new Map<string, string | undefined>();
const topics = new Map<string, boolean | undefined>();
const { ingest } = createIngest(db, registry, {
  onInbound: async (_tx, ev) => {
    heard.set(ev.text, ev.email);
    topics.set(ev.text, ev.newTopic);
  },
});

const eml = (id: string, extra = "") =>
  `From: Asha Menon <Asha.${T}@example.com>\r
To: ${INBOX}\r
Subject: Booking question\r
Message-ID: <${id}@mail.example.com>\r
${extra}MIME-Version: 1.0\r
Content-Type: multipart/mixed; boundary="b1"\r
\r
--b1\r
Content-Type: text/plain; charset="UTF-8"\r
\r
Can I book Thursday at 4?\r
\r
On Sun, 6 Dec 2026 at 18:02, Lumen <support@lumen.test> wrote:\r
> Old message\r
--b1\r
Content-Type: application/pdf; name="report.pdf"\r
Content-Disposition: attachment; filename="report.pdf"\r
Content-Transfer-Encoding: base64\r
\r
JVBERi0xLjQKJcfsj6IK\r
--b1--\r
`;

/** What SES would send after saving the email: here the email sits in Relay's own storage. */
async function receive(
  raw: string,
  key: string,
  to = INBOX,
  { source = "x", ...verdicts }: { source?: string; [verdict: string]: unknown } = {},
) {
  await fileStorage().put(key, new TextEncoder().encode(raw));
  const payload = {
    notificationType: "Received",
    mail: { messageId: key, timestamp: new Date().toISOString(), source, destination: [to] },
    receipt: {
      recipients: [to],
      spamVerdict: { status: "PASS" },
      virusVerdict: { status: "PASS" },
      ...verdicts,
      action: { type: "S3", bucketName: LOCAL_MAIL_BUCKET, objectKey: key },
    },
  };
  const prepared = await registry.prepare("ses", payload);
  assert.ok(prepared, "the email is read and parsed once");
  return ingest(registry.parse("ses", prepared));
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: ids.org, name: "Lumen Mail Test", slug: `lumen-mail-${T}`, createdAt: new Date() });
  await db
    .insert(schema.branch)
    .values({ id: ids.branch, organizationId: ids.org, name: "Marina", slug: `marina-mail-${T}` });
  await db.insert(schema.channelAccount).values({
    id: ids.channel,
    organizationId: ids.org,
    type: "email",
    provider: "ses",
    externalId: INBOX,
    displayName: "Lumen support",
    credentials: "test",
    status: "active",
    branchId: ids.branch,
    providerMeta: { inboundAddress: INBOX, fromName: "Lumen support" },
  });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, ids.org));
  await pg.end();
});

describe("email channel", () => {
  let conversationId = "";

  it("turns a received email into a contact, an open conversation and an email with its file", async () => {
    const result = await receive(eml(`m1-${T}`), `inbound-mail/test/${T}-1.eml`);
    assert.equal(result.unrouted, 0);
    assert.equal(result.media.length, 1, "the PDF is queued for download");

    const [msg] = await db
      .select()
      .from(schema.message)
      .where(eq(schema.message.channelAccountId, ids.channel));
    assert.ok(msg);
    assert.equal(msg.type, "email");
    const content = msg.content as { subject: string; text: string; fullText: string | null };
    assert.equal(content.subject, "Booking question");
    assert.equal(content.text, "Can I book Thursday at 4?");
    assert.match(content.fullText ?? "", /Old message/);
    assert.equal(msg.externalId, `m1-${T}@mail.example.com`);

    const [conv] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, msg.conversationId));
    assert.ok(conv);
    conversationId = conv.id;
    assert.equal(conv.status, "open");
    assert.equal(conv.windowExpiresAt?.getTime(), ALWAYS_OPEN.getTime(), "email never closes for replies");
    assert.equal(
      (conv.lastMessagePreview as { text: string }).text,
      "Booking question — Can I book Thursday at 4?",
    );

    const [contact] = await db
      .select()
      .from(schema.contact)
      .where(eq(schema.contact.id, conv.contactId ?? ""));
    assert.equal(contact?.email, `asha.${T}@example.com`);
    assert.equal(contact?.name, "Asha Menon");

    const [file] = await db.select().from(schema.attachment).where(eq(schema.attachment.messageId, msg.id));
    assert.equal(file?.kind, "document");
    assert.equal(file?.fileName, "report.pdf");
    const bytes = await registry
      .get("email")
      ?.fetchMedia(
        { externalId: INBOX, credentials: { accessToken: "" }, providerMeta: {} },
        file?.providerMediaId ?? "",
        1e6,
      );
    assert.equal(
      Buffer.from(bytes?.bytes ?? [])
        .subarray(0, 8)
        .toString(),
      "%PDF-1.4",
    );

    const [channel] = await db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, ids.channel));
    assert.ok(
      (channel?.providerMeta as { firstReceivedAt?: string } | undefined)?.firstReceivedAt,
      "forwarding is shown as working",
    );
  });

  it("stores a repeated notification once", async () => {
    await receive(eml(`m1-${T}`), `inbound-mail/test/${T}-1b.eml`);
    const rows = await db
      .select()
      .from(schema.message)
      .where(eq(schema.message.channelAccountId, ids.channel));
    assert.equal(rows.length, 1);
  });

  it("keeps an out-of-office reply without reopening a closed conversation", async () => {
    await db
      .update(schema.conversation)
      .set({ status: "closed" })
      .where(eq(schema.conversation.id, conversationId));
    await receive(eml(`ooo-${T}`, "Auto-Submitted: auto-replied\r\n"), `inbound-mail/test/${T}-2.eml`);
    const [conv] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, conversationId));
    assert.equal(conv?.status, "closed");
    await db
      .update(schema.conversation)
      .set({ status: "open" })
      .where(eq(schema.conversation.id, conversationId));
  });

  it("moves our email's status from delivery news, and opts out a hard bounce", async () => {
    const msgId = `msg_mail_${T}`;
    await db.insert(schema.message).values({
      id: msgId,
      organizationId: ids.org,
      conversationId,
      channelAccountId: ids.channel,
      direction: "outbound",
      senderType: "user",
      type: "email",
      content: { type: "email", subject: "Re: Booking question", text: "Yes", html: "<p>Yes</p>" },
      externalId: `ses-${T}`,
      status: "accepted",
      sentAt: new Date(),
    });
    const [inbox, domain] = INBOX.split("@");
    const event = (eventType: string, extra: Record<string, unknown>) => ({
      eventType,
      mail: {
        messageId: `ses-${T}`,
        timestamp: new Date().toISOString(),
        destination: [`asha.${T}@example.com`],
        tags: { relay_message: [msgId], relay_inbox: [inbox], relay_domain: [domain] },
      },
      ...extra,
    });
    await ingest(
      registry.parse(
        "ses",
        event("Delivery", { delivery: { timestamp: new Date().toISOString(), recipients: [] } }),
      ),
    );
    let [row] = await db.select().from(schema.message).where(eq(schema.message.id, msgId));
    assert.equal(row?.status, "delivered");

    // A second email to the same address bounces (SES sends Bounce instead of Delivery).
    await db.update(schema.message).set({ status: "accepted" }).where(eq(schema.message.id, msgId));
    await ingest(
      registry.parse(
        "ses",
        event("Bounce", {
          bounce: {
            bounceType: "Permanent",
            bounceSubType: "General",
            timestamp: new Date().toISOString(),
            bouncedRecipients: [
              { emailAddress: `asha.${T}@example.com`, diagnosticCode: "550 no such user" },
            ],
          },
        }),
      ),
    );
    [row] = await db.select().from(schema.message).where(eq(schema.message.id, msgId));
    assert.equal(row?.status, "failed");
    const [conv] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, conversationId));
    const optOuts = await db
      .select()
      .from(schema.contactOptOut)
      .where(
        and(
          eq(schema.contactOptOut.contactId, conv?.contactId ?? ""),
          eq(schema.contactOptOut.channelAccountId, ids.channel),
        ),
      );
    assert.equal(optOuts[0]?.source, "bounced");
  });

  it("tells the AI agent who may be answered, and nothing about automatic mail", async () => {
    const mail = (id: string, subject: string, from: string, extra = "") =>
      `From: ${from}\r\nTo: ${INBOX}\r\nSubject: ${subject}\r\nMessage-ID: <${id}@x>\r\n${extra}\r\nHello\r\n`;
    const pass = { status: "PASS" };
    const gray = { status: "GRAY" };
    const people = `lea.${T}@shop.example`;
    await receive(mail(`v1${T}`, "Checked", people), `t/${T}-v1.eml`, INBOX, { dmarcVerdict: pass });
    await receive(mail(`v2${T}`, "Same domain", people), `t/${T}-v2.eml`, INBOX, {
      source: "bounce@shop.example",
      spfVerdict: pass,
      dmarcVerdict: gray,
    });
    await receive(mail(`v3${T}`, "Forged", people), `t/${T}-v3.eml`, INBOX, {
      source: "me@forger.example",
      spfVerdict: pass,
      dmarcVerdict: gray,
    });
    await receive(
      mail(`v4${T}`, "Elsewhere", people, `Reply-To: other.${T}@example.org\r\n`),
      `t/${T}-v4.eml`,
      INBOX,
      { dmarcVerdict: pass },
    );
    await receive(
      mail(`v5${T}`, "Away", people, "Auto-Submitted: auto-replied\r\n"),
      `t/${T}-v5.eml`,
      INBOX,
      { dmarcVerdict: pass },
    );
    await receive(mail(`v6${T}`, "Receipt", `no-reply.${T}@shop.example`), `t/${T}-v6.eml`, INBOX, {
      dmarcVerdict: pass,
    });
    assert.deepEqual(
      ["Checked", "Same domain", "Forged", "Elsewhere", "Away", "Receipt"].map((x) => [
        x,
        heard.get(`${x}\nHello`),
      ]),
      [
        ["Checked", "answer"],
        ["Same domain", "answer"],
        ["Forged", "draft"],
        ["Elsewhere", "draft"],
        ["Away", undefined],
        ["Receipt", undefined],
      ],
    );
    await receive(
      mail(`v7${T}`, "Re: Checked", people, `In-Reply-To: <ours${T}@x>\r\n`),
      `t/${T}-v7.eml`,
      INBOX,
      { dmarcVerdict: pass },
    );
    assert.deepEqual([topics.get("Checked\nHello"), topics.get("Re: Checked\nHello")], [true, false]);
  });
});

describe("email received directly (the business's MX points at SES)", () => {
  const OWN = `support@lumen-${T}.test`;
  const setMeta = (domainStatus: string) =>
    db
      .update(schema.channelAccount)
      .set({
        providerMeta: { inboundAddress: INBOX, fromName: "Lumen support", fromAddress: OWN, domainStatus },
      })
      .where(eq(schema.channelAccount.id, ids.channel));
  const count = async () =>
    (await db.select().from(schema.message).where(eq(schema.message.channelAccountId, ids.channel))).length;

  it("is not delivered while the domain isn't verified", async () => {
    await setMeta("pending");
    const before = await count();
    const result = await receive(eml(`d1-${T}`), `inbound-mail/test/${T}-d1.eml`, OWN);
    assert.equal(result.unrouted, 1);
    assert.equal(await count(), before);
  });

  it("lands in the inbox whose verified own address it was sent to", async () => {
    await setMeta("verified");
    const before = await count();
    const result = await receive(eml(`d2-${T}`), `inbound-mail/test/${T}-d2.eml`, OWN.toUpperCase());
    assert.equal(result.unrouted, 0);
    assert.equal(await count(), before + 1);
  });

  it("is not delivered for another address on the same domain", async () => {
    const result = await receive(eml(`d3-${T}`), `inbound-mail/test/${T}-d3.eml`, `sales@lumen-${T}.test`);
    assert.equal(result.unrouted, 1);
  });
});
