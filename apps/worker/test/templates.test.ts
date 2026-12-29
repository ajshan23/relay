import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * What a template counts as follows the channel: WhatsApp can approve a utility template as marketing, or
 * move it later. On the local drill database with an in-process fake Meta; no real data, nothing sent.
 */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
assert.match(URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");
process.env.DATABASE_URL = URL;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");

/** Meta's copy of the template, and everything posted to it. */
let atMeta: Record<string, unknown> = {};
const posted: Record<string, unknown>[] = [];
const meta = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (req.method === "GET")
      return res.end(JSON.stringify(req.url?.includes("message_templates") ? { data: [atMeta] } : atMeta));
    posted.push(JSON.parse(raw));
    res.end(JSON.stringify({ success: true, id: atMeta.id, status: "PENDING", category: atMeta.category }));
  });
});
await new Promise<void>((r) => meta.listen(0, "127.0.0.1", r));
process.env.META_GRAPH_URL = `http://127.0.0.1:${(meta.address() as AddressInfo).port}`;

const { encryptSecret, newId } = await import("@relay/core");
const { purposeNotice } = await import("@relay/core/templates");
const { and, createDb, eq, schema, sql } = await import("@relay/db");
const { createWebhookProcessor } = await import("../src/channels/webhooks");
const { createTemplateProcessor } = await import("../src/channels/templates");

const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const org = `org_tp${T}`;
const branch = `br_tp${T}`;
const [first, second] = [`ch_tp1${T}`, `ch_tp2${T}`];
const externalId = `88${Date.now()}`;
const otherId = `99${Date.now()}`;
const template = newId("template");
const TEXT = "Hi {{name}}, your trial ends soon.";

const news: { type: string; templateId?: string; moved?: boolean }[] = [];
const redis = {
  publish: async (_: string, raw: string) => {
    news.push(JSON.parse(raw));
    return 1;
  },
};
const receive = createWebhookProcessor({ db, mediaQueue: { add: async () => 0 } as never, redis });
const work = createTemplateProcessor({ db, redis });

let seq = 0;
async function webhook(field: string, value: Record<string, unknown>) {
  const id = newId("webhookEvent");
  await db.insert(schema.webhookEvent).values({
    id,
    provider: "meta",
    object: "whatsapp_business_account",
    dedupeKey: `tp${T}-${++seq}`,
    payload: {
      object: "whatsapp_business_account",
      entry: [
        {
          id: `waba${T}`,
          changes: [{ field, value: { message_template_id: Number(externalId), ...value } }],
        },
      ],
    },
  });
  await receive({ data: { eventId: id } } as never);
}
const publish = (scope = `waba:waba${T}`) =>
  work({
    data: { action: "publish", templateId: template, scope },
    attemptsMade: 0,
    opts: { attempts: 5 },
  } as never);
const purpose = async () =>
  (await db.select().from(schema.messageTemplate).where(eq(schema.messageTemplate.id, template)))[0]?.purpose;
/** What people are told: the kind of news, from, to, the day it's planned for, and whether it was read. */
const told = async () => {
  const [t] = await db.select().from(schema.messageTemplate).where(eq(schema.messageTemplate.id, template));
  const n = t ? purposeNotice(t, new Date(1_746_082_800_000)) : null;
  return n ? [n.kind, n.from, n.to, n.kind === "planned" ? n.at?.getTime() : !!n.at, n.seen] : null;
};
const read = () =>
  db
    .update(schema.messageTemplate)
    .set({ purposeSeenAt: new Date() })
    .where(eq(schema.messageTemplate.id, template));
const copy = async (channelAccountId = first) =>
  (
    await db
      .select()
      .from(schema.templateChannel)
      .where(
        and(
          eq(schema.templateChannel.templateId, template),
          eq(schema.templateChannel.channelAccountId, channelAccountId),
        ),
      )
  )[0];
const written = (over: { purpose?: string; body?: string }) =>
  db
    .update(schema.messageTemplate)
    .set({
      purpose: over.purpose ?? "updates",
      content: { header: null, body: over.body ?? TEXT, footer: null, buttons: [] },
      purposeFrom: null,
      purposeChangedAt: null,
      purposeNext: null,
      purposeNextAt: null,
      purposeSeenAt: null,
    })
    .where(eq(schema.messageTemplate.id, template));
const place = (channelAccountId: string, over: Partial<typeof schema.templateChannel.$inferInsert> = {}) =>
  db.insert(schema.templateChannel).values({
    id: newId("templateChannel"),
    organizationId: org,
    templateId: template,
    channelAccountId,
    scope: `waba:waba${T}`,
    externalId,
    status: "ready",
    ...over,
  });

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  const credentials = encryptSecret({ accessToken: "t" }, process.env.CHANNEL_SECRET_KEY ?? "");
  await db.insert(schema.channelAccount).values(
    [first, second].map((id, i) => ({
      id,
      organizationId: org,
      type: "whatsapp" as const,
      provider: "meta" as const,
      externalId: `pn${id}`,
      displayName: `Number ${i + 1}`,
      credentials,
      providerMeta: { wabaId: i ? `other${T}` : `waba${T}` },
      status: "active" as const,
      branchId: branch,
    })),
  );
  await db.insert(schema.messageTemplate).values({
    id: template,
    organizationId: org,
    name: "Trial ending",
    slug: "trial_ending",
    purpose: "updates",
    content: {},
    variables: [{ name: "name", example: "Asha" }],
  });
});
beforeEach(async () => {
  posted.length = 0;
  news.length = 0;
  await db.delete(schema.templateChannel).where(eq(schema.templateChannel.templateId, template));
  await written({});
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.execute(sql`delete from webhook_event where dedupe_key like ${`tp${T}-%`}`);
  meta.close();
  await pg.end();
});

const approved = (category: string, text = TEXT) => {
  atMeta = {
    id: externalId,
    name: "trial_ending",
    language: "en",
    status: "APPROVED",
    category,
    components: [{ type: "BODY", text }],
  };
};

describe("what a template counts as", () => {
  it("follows Meta when it approves a utility template as marketing", async () => {
    await place(first, { status: "in_review" });
    await webhook("message_template_status_update", {
      event: "APPROVED",
      reason: "NONE",
      message_template_category: "MARKETING",
    });
    assert.deepEqual([(await copy())?.status, await purpose()], ["ready", "marketing"]);
    assert.ok(news.some((n) => n.type === "template.updated" && n.templateId === template && n.moved));
    assert.deepEqual(await told(), ["moved", "updates", "marketing", true, false]);
  });

  it("keeps the purpose somebody just chose while the change is still being reviewed or was refused", async () => {
    await place(first, { status: "in_review" });
    await written({ purpose: "marketing" });
    for (const event of ["PENDING", "REJECTED"])
      await webhook("message_template_status_update", { event, message_template_category: "UTILITY" });
    assert.equal(await purpose(), "marketing");
  });

  it("tells people a day ahead without changing anything, then follows the move and tells them again", async () => {
    await place(first);
    const ahead = () =>
      webhook("template_category_update", {
        new_category: "UTILITY",
        correct_category: "MARKETING",
        category_update_timestamp: 1_746_169_200,
      });
    const planned = ["planned", "updates", "marketing", 1_746_169_200_000];
    await ahead();
    assert.deepEqual([await purpose(), news.length, news[0]?.moved], ["updates", 1, true]);
    assert.deepEqual(await told(), [...planned, false]);
    // The same notice again isn't news to somebody who read it.
    await read();
    await ahead();
    assert.deepEqual([await told(), news.length], [[...planned, true], 1]);
    await webhook("template_category_update", { previous_category: "UTILITY", new_category: "MARKETING" });
    assert.deepEqual([await purpose(), news.length], ["marketing", 2]);
    assert.deepEqual(await told(), ["moved", "updates", "marketing", true, false]);
    // Moved back after a review.
    await webhook("template_category_update", { previous_category: "MARKETING", new_category: "UTILITY" });
    assert.deepEqual(await told(), ["moved", "marketing", "updates", true, false]);
  });

  it("stops saying it will move when the day passed and nothing came", async () => {
    await place(first);
    await webhook("template_category_update", {
      new_category: "UTILITY",
      correct_category: "MARKETING",
      category_update_timestamp: 1_745_800_000,
    });
    assert.equal(await told(), null);
  });

  it("says nothing when an approval brings the type that was asked for", async () => {
    await place(first, { status: "in_review" });
    await webhook("message_template_status_update", {
      event: "APPROVED",
      message_template_category: "UTILITY",
    });
    assert.deepEqual([await told(), news.length, news[0]?.moved], [null, 1, undefined]);
  });

  it("sends an edit with Meta's category when Relay still says utility, and then says marketing", async () => {
    await place(first, { status: "in_review" });
    approved("MARKETING", "The old text.");
    await publish();
    assert.equal(posted.length, 1);
    assert.equal(posted[0]?.category, "MARKETING");
    const now = await copy();
    assert.deepEqual([now?.status, now?.error, await purpose()], ["in_review", null, "marketing"]);
  });

  it("follows the category Meta gives a new template at once", async () => {
    await place(first, { status: "in_review", externalId: null });
    approved("MARKETING");
    await publish();
    assert.equal(posted[0]?.category, "UTILITY");
    assert.deepEqual([(await copy())?.externalId, await purpose()], [externalId, "marketing"]);
    assert.deepEqual([await told(), news[0]?.moved], [["moved", "updates", "marketing", true, false], true]);
  });

  it("puts older templates right when they are imported again", async () => {
    await place(first);
    approved("MARKETING");
    await work({ data: { action: "sync", channelAccountId: first } } as never);
    assert.equal(await purpose(), "marketing");
  });

  it("stays marketing while one business account counts it so, and edits each with its own category", async () => {
    await place(first);
    await place(second, { externalId: otherId, scope: `waba:other${T}` });
    await webhook("template_category_update", { new_category: "MARKETING" });
    await webhook("template_category_update", {
      message_template_id: Number(otherId),
      new_category: "UTILITY",
    });
    assert.equal(await purpose(), "marketing");
    approved("UTILITY", "The old text.");
    atMeta.id = otherId;
    await publish(`waba:other${T}`);
    assert.equal(posted[0]?.category, "UTILITY");
    assert.equal(await purpose(), "marketing");
  });

  it("never turns a code template into another kind", async () => {
    await place(first);
    await written({ purpose: "login" });
    await webhook("template_category_update", { new_category: "MARKETING" });
    assert.equal(await purpose(), "login");
  });
});
