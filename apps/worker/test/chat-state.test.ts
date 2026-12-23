import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/* The facts the inbox counts by, kept on the conversation by triggers on `message` (migration 0047). */

process.env.DATABASE_URL ??= "postgres://relay:relay@localhost:5544/relay_drill";
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";

const { createDb, eq, inArray, schema, sql } = await import("@relay/db");
const { createChatStateCheck } = await import("../src/maintenance/chat-state");

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const org = `org_s${T}`;
const chats = Array.from({ length: 12 }, (_, i) => `cv_s${T}_${i}`);
let seq = 0;

type Kind = "customer" | "reaction" | "history" | "team" | "agent" | "note" | "handoff" | "broadcast";
const shapes: Record<Kind, [string, string, string, Record<string, unknown>]> = {
  customer: ["inbound", "contact", "text", { type: "text", text: "hi" }],
  reaction: ["inbound", "contact", "reaction", { type: "reaction", emoji: "👍" }],
  history: ["inbound", "contact", "text", { type: "text", text: "old", via: "phone_app_history" }],
  team: ["outbound", "user", "text", { type: "text", text: "hello" }],
  agent: ["outbound", "ai_agent", "text", { type: "text", text: "I can help" }],
  note: ["outbound", "user", "note", { type: "note", text: "call them" }],
  handoff: ["outbound", "ai_agent", "note", { type: "note", text: "x", handoff: { reason: "billing" } }],
  broadcast: ["outbound", "system", "template", { type: "template", name: "sale" }],
};
/** `minute` orders messages by when they were sent, whatever order they are saved in. */
const row = (chat: string, kind: Kind, minute: number) => {
  const [direction, senderType, type, content] = shapes[kind];
  return {
    id: `msg_s${T}_${++seq}`,
    organizationId: org,
    conversationId: chat,
    channelAccountId: `ch_s${T}`,
    direction,
    senderType,
    type,
    content,
    status: direction === "inbound" ? "received" : "sent",
    sentAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
  } as typeof schema.message.$inferInsert;
};
const add = (...rows: ReturnType<typeof row>[]) => db.insert(schema.message).values(rows);
const state = async (chat: string) => {
  const [c] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, chat));
  const minute = (d: Date | null | undefined) => (d ? (d.getTime() - Date.UTC(2026, 0, 1)) / 60_000 : null);
  return {
    unread: minute(c?.unreadAt),
    last: c?.lastReal,
    lastAt: minute(c?.lastRealAt),
    team: minute(c?.teamRepliedAt),
    handoff: minute(c?.handoffAt),
    reason: c?.handoffReason,
  };
};

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: `br_s${T}`, organizationId: org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values({
    id: `ch_s${T}`,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pns${T}`,
    displayName: "Lumen",
    credentials: "x",
    branchId: `br_s${T}`,
  });
  for (const id of chats) {
    await db
      .insert(schema.contact)
      .values({ id: `ct_${id}`, organizationId: org, branchId: `br_s${T}`, name: "Asha" });
    await db.insert(schema.contactIdentity).values({
      id: `ci_${id}`,
      organizationId: org,
      contactId: `ct_${id}`,
      branchId: `br_s${T}`,
      channelType: "whatsapp",
      scope: "waba",
      externalId: id,
    });
    await db.insert(schema.conversation).values({
      id,
      organizationId: org,
      branchId: `br_s${T}`,
      channelAccountId: `ch_s${T}`,
      contactId: `ct_${id}`,
      contactIdentityId: `ci_${id}`,
    });
  }
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await pg.end();
});

describe("chat facts", () => {
  it("follow the messages, in whatever order they are saved", async () => {
    const chat = chats[0] as string;
    await add(row(chat, "history", 1), row(chat, "reaction", 2), row(chat, "note", 3));
    assert.deepEqual(await state(chat), {
      unread: null,
      last: null,
      lastAt: null,
      team: null,
      handoff: null,
      reason: null,
    });
    await add(row(chat, "customer", 10));
    await add(row(chat, "agent", 12), row(chat, "handoff", 13));
    // Arrives late, was sent earlier: nothing moves back.
    await add(row(chat, "customer", 5));
    assert.deepEqual(await state(chat), {
      unread: 10,
      last: "outbound:ai_agent",
      lastAt: 12,
      team: null,
      handoff: 13,
      reason: "billing",
    });
    await add(row(chat, "team", 20));
    assert.deepEqual(await state(chat), {
      unread: 10,
      last: "outbound:user",
      lastAt: 20,
      team: 20,
      handoff: 13,
      reason: "billing",
    });
  });

  it("go back when the newest message is removed, and ignore ticks", async () => {
    const chat = chats[1] as string;
    const sale = row(chat, "broadcast", 30);
    await add(row(chat, "customer", 10), sale);
    assert.equal((await state(chat)).last, "outbound:system");
    await db
      .update(schema.message)
      .set({ status: "read", readAt: new Date() })
      .where(eq(schema.message.id, sale.id));
    assert.equal((await state(chat)).lastAt, 30);
    await db.delete(schema.message).where(eq(schema.message.id, sale.id));
    assert.deepEqual(await state(chat), {
      unread: 10,
      last: "inbound:contact",
      lastAt: 10,
      team: null,
      handoff: null,
      reason: null,
    });
  });

  it("stay right through hundreds of random changes at once", async () => {
    const kinds = Object.keys(shapes) as Kind[];
    // A fixed list of "random" numbers, so a failure happens again.
    let n = 7;
    const random = (max: number) => {
      n = (n * 48271) % 2147483647;
      return n % max;
    };
    const mine: string[] = [];
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 250; i++) {
      const rows = Array.from({ length: 1 + random(5) }, () =>
        row(chats[2 + random(10)] as string, kinds[random(kinds.length)] as Kind, random(500)),
      );
      mine.push(...rows.map((r) => r.id));
      work.push(add(...rows));
      if (i % 5 === 4) {
        await Promise.all(work.splice(0));
        const gone = Array.from({ length: 2 }, () => mine[random(mine.length)] as string);
        work.push(db.delete(schema.message).where(inArray(schema.message.id, gone)));
        work.push(
          db
            .update(schema.message)
            .set({ sentAt: new Date(Date.UTC(2026, 0, 1, 0, random(500))) })
            .where(eq(schema.message.id, mine[random(mine.length)] as string)),
        );
      }
    }
    await Promise.all(work);
    const check = createChatStateCheck({ db });
    await db.execute(
      sql`update conversation set updated_at = now() at time zone 'utc' where organization_id = ${org}`,
    );
    assert.equal((await check()).repaired, 0);
  });

  it("are repaired by the hourly check when something did go wrong", async () => {
    const chat = chats[1] as string;
    const right = await state(chat);
    await db
      .update(schema.conversation)
      .set({ lastReal: "outbound:user", unreadAt: null, updatedAt: new Date() })
      .where(eq(schema.conversation.id, chat));
    const done = await createChatStateCheck({ db })();
    assert.ok(done.repaired >= 1);
    assert.deepEqual(await state(chat), right);
  });
});
