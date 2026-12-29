import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * The website chat's public side, on the local drill database: which websites may show it, that a visitor
 * only ever reaches their own chat, what they're shown of it, and what strangers can't do.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-webchat-test-${process.pid}`;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { webchatChannel, webchatLimits, webchatOnlineKey } = await import("@relay/core/webchat");
const { newWebchatVisitor } = await import("@relay/core/webchat-token");
const { createDb, desc, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { Hono } = await import("hono");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { createEventHub } = await import("../src/modules/events/hub");
const { webchatStreamRoutes } = await import("../src/modules/webchat/stream");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_wc${T}`;
const branch = `br_wc${T}`;
const users: string[] = [];
let owner = "";
let viewer = "";
let address = 0;

type Json = Record<string, unknown>;
type Channel = { id: string; externalId: string; displayPhone: string; providerMeta: Json; status: string };

async function signIn(role: "owner" | "member") {
  const email = `${role}.${T}@webchat.test`;
  const password = "Webchat-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name: role } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId: user.id, role, createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  return cookie;
}

const team = async (method: string, path: string, json?: unknown, cookie = owner) => {
  const res = await app.request(`/api/channels/website${path}`, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return { status: res.status, body: (await res.json()) as Json & { channel: Channel } };
};
const add = async (o: Json = {}) =>
  (await team("POST", `?branch=${branch}`, { name: "Lumen", sites: ["https://www.lumen.example/"], ...o }))
    .body.channel;
const config = async (key: string, origin?: string) => {
  const res = await app.request(`/api/webchat/config/${key}`, { headers: origin ? { origin } : {} });
  return { headers: res.headers, body: (await res.json()) as Json };
};
const open = async (key: string, o: { token?: string; site?: string | null } = {}) => {
  const res = await app.request("/api/webchat/open", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": `198.51.100.${address}` },
    body: JSON.stringify({ key, token: o.token ?? null, site: o.site === undefined ? null : o.site }),
  });
  return { status: res.status, body: (await res.json()) as Json & { token: string; messages: Json[] } };
};
const visit = async (key: string, token: string, method: string, path: string, json?: unknown) => {
  const form = json instanceof FormData;
  const res = await app.request(`/api/webchat${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "x-relay-chat": key,
      "x-real-ip": `198.51.100.${address}`,
      ...(json && !form ? { "content-type": "application/json" } : {}),
    },
    body: form ? json : json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json & { messages: Json[] } };
};
let n = 0;
const clientId = () => `client-${T}-${++n}`;
const newestEvent = async () => {
  const e = schema.webhookEvent;
  const [row] = await db.select().from(e).where(eq(e.provider, "webchat")).orderBy(desc(e.id)).limit(1);
  return row?.payload as Json & { visitor: Json; message: Json; page: Json | null };
};

/** What the worker makes of a first message: the contact, the chat and the message. */
async function chatOf(channel: Channel, token: string) {
  const visitorId = token.split(".")[0] as string;
  const contactId = newId("contact");
  const identityId = newId("contactIdentity");
  const id = newId("conversation");
  await db
    .insert(schema.contact)
    .values({ id: contactId, organizationId: org, branchId: branch, source: "website" });
  await db.insert(schema.contactIdentity).values({
    id: identityId,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: "webchat",
    scope: channel.externalId,
    externalId: visitorId,
  });
  await db.insert(schema.conversation).values({
    id,
    organizationId: org,
    branchId: branch,
    channelAccountId: channel.id,
    contactId,
    contactIdentityId: identityId,
  });
  let at = Date.now() - 60_000;
  return {
    id,
    visitorId,
    say: async (o: Partial<typeof schema.message.$inferInsert> & { content: Json; type: string }) => {
      const messageId = newId("message");
      at += 1000;
      await db.insert(schema.message).values({
        id: messageId,
        organizationId: org,
        conversationId: id,
        channelAccountId: channel.id,
        direction: "outbound",
        senderType: "user",
        status: "accepted",
        externalId: `relay:${messageId}`,
        sentAt: new Date(at),
        ...o,
      });
      return messageId;
    },
  };
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Webchat test", slug: org, createdAt: new Date() });
  await ensureBuiltInRoles(db, org);
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Marina", slug: "marina" });
  owner = await signIn("owner");
  viewer = await signIn("member");
});
beforeEach(() => {
  address++;
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await db.delete(schema.webhookEvent).where(eq(schema.webhookEvent.provider, "webchat"));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

describe("setting up a website chat", () => {
  it("adds one with its own code, for people who may change channels only", async () => {
    assert.equal(
      (await team("POST", `?branch=${branch}`, { name: "X", sites: ["a.com"] }, viewer)).status,
      403,
    );
    const ch = await add();
    assert.match(ch.externalId, /^web_[\w-]{20}$/);
    assert.deepEqual(ch.providerMeta.sites, ["lumen.example"]);
    assert.equal("credentials" in ch, false);
    const res = await team("PATCH", `/${ch.id}`, {
      colour: "#0e9384",
      questions: ["Prices?", "", "Prices?"],
    });
    assert.equal(res.body.channel.providerMeta.colour, "#0e9384");
    assert.deepEqual(res.body.channel.providerMeta.questions, ["Prices?"]);
    assert.deepEqual(res.body.channel.providerMeta.sites, ["lumen.example"], "what isn't sent stays");
  });

  it("counts as a way to reach Mira on the first-day screens", async () => {
    await add();
    const res = await app.request(`/api/start?branch=${branch}`, { headers: { cookie: owner } });
    const start = (await res.json()) as Json;
    assert.deepEqual([start.whatsapp, start.website], [false, true]);
  });

  it("says what's wrong in words", async () => {
    const no = await team("POST", `?branch=${branch}`, { name: "X", sites: ["not a website"] });
    assert.equal(no.status, 422);
    assert.match(String(no.body.message), /isn't a website address/);
    assert.equal((await team("POST", `?branch=${branch}`, { name: "X", sites: [] })).status, 422);
    const ch = await add();
    assert.equal((await team("PATCH", `/${ch.id}`, { colour: "red;}body{display:none" })).status, 422);
  });
});

describe("the button on a website", () => {
  it("shows on the business's own websites and nowhere else", async () => {
    const ch = await add();
    for (const site of ["https://lumen.example", "https://www.lumen.example", "https://shop.lumen.example"]) {
      const res = await config(ch.externalId, site);
      assert.equal(res.body.on, true, site);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      assert.equal(res.headers.get("access-control-allow-credentials"), null);
    }
    for (const site of [
      "https://evil.example",
      "https://notlumen.example",
      "https://lumen.example.evil.test",
    ])
      assert.deepEqual((await config(ch.externalId, site)).body, {
        on: false,
        reason: "website_not_allowed",
      });
    assert.equal((await config("web_aaaaaaaaaaaaaaaaaaaa")).body.on, false);
    assert.equal((await open(ch.externalId, { site: "https://evil.example" })).status, 404);
    assert.equal((await open(ch.externalId, { site: "https://www.lumen.example" })).status, 200);
  });

  it("notes where it was seen, and stops when it's disconnected", async () => {
    const ch = await add();
    await config(ch.externalId, "https://www.lumen.example");
    await new Promise((r) => setTimeout(r, 150));
    const [row] = await db.select().from(schema.channelAccount).where(eq(schema.channelAccount.id, ch.id));
    assert.equal(row?.providerMeta.seenOn, "lumen.example");
    const off = await add();
    await app.request(`/api/channels/${off.id}`, { method: "DELETE", headers: { cookie: owner } });
    assert.equal((await config(off.externalId)).body.on, false);
    assert.equal((await open(off.externalId)).status, 404);
    assert.equal((await team("POST", `/${off.id}/on`)).body.channel.externalId, off.externalId);
  });
});

describe("a visitor", () => {
  it("writes: the message is stored once, with the page and without what's private in its address", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const id = clientId();
    const page = { url: "https://lumen.example/pricing?email=a@b.com#x", title: "Pricing" };
    for (const _ of [1, 2])
      assert.equal(
        (await visit(ch.externalId, token, "POST", "/messages", { id, text: "Hello", page })).status,
        202,
      );
    const e = schema.webhookEvent;
    const all = await db.select({ p: e.payload }).from(e).where(eq(e.provider, "webchat"));
    assert.equal(all.filter((r) => (r.p as { message: { id: string } }).message.id === id).length, 1);
    const saved = await newestEvent();
    assert.deepEqual(saved.page, { url: "https://lumen.example/pricing", title: "Pricing" });
    assert.equal(saved.visitor.id, token.split(".")[0]);
    // The team sees the page as a link, so it's never somebody else's.
    const elsewhere = { url: "https://evil.example/login", title: "Pricing" };
    await visit(ch.externalId, token, "POST", "/messages", { id: clientId(), text: "Hi", page: elsewhere });
    assert.equal((await newestEvent()).page, null);
  });

  it("can't use a made-up pass, or one from another business's chat", async () => {
    const [a, b] = [await add(), await add()];
    const { token } = (await open(a.externalId)).body;
    const other = newWebchatVisitor("another secret", a.externalId).token;
    for (const [key, t] of [
      [b.externalId, token],
      [a.externalId, other],
      [a.externalId, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`],
      [a.externalId, ""],
    ] as const)
      for (const [method, path] of [
        ["GET", "/messages"],
        ["POST", "/messages"],
        ["POST", "/seen"],
        ["POST", "/files"],
      ] as const)
        assert.equal(
          (await visit(key, t, method, path, method === "POST" ? { id: "x" } : undefined)).status,
          404,
        );
    // A pass that isn't ours is replaced, never trusted.
    assert.notEqual((await open(a.externalId, { token: other })).body.token, other);
    assert.equal((await open(a.externalId, { token })).body.token, token);
  });

  it("sees their own chat, and nothing the team keeps to itself", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const chat = await chatOf(ch, token);
    await chat.say({
      type: "text",
      content: { type: "text", text: "Hi", context: { page: null } },
      direction: "inbound",
      senderType: "contact",
      status: "received",
      externalId: `${chat.visitorId}:my-own-id-1`,
    });
    await chat.say({
      type: "text",
      content: { type: "text", text: "Hello!", secretNote: "x" },
      senderUserId: users[0],
    });
    await chat.say({ type: "note", content: { type: "note", text: "Rude customer" }, status: "sent" });
    await chat.say({ type: "text", content: { type: "text", text: "never sent" }, status: "failed" });
    await chat.say({ type: "text", content: { type: "text", text: "not yet" }, status: "queued" });
    const { body } = await visit(ch.externalId, token, "GET", "/messages");
    assert.deepEqual(
      body.messages.map((m) => m.text),
      ["Hi", "Hello!"],
    );
    assert.equal(body.messages[0]?.clientId, "my-own-id-1");
    assert.deepEqual(Object.keys(body.messages[1] ?? {}).sort(), ["at", "from", "id", "text"]);
    assert.equal((await open(ch.externalId, { token })).body.messages.length, 2);
    // Someone else's pass finds an empty chat.
    const stranger = (await open(ch.externalId)).body.token;
    assert.deepEqual((await visit(ch.externalId, stranger, "GET", "/messages")).body.messages, []);
  });

  it("taps a choice: only one that was offered, in the words it was offered in", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const chat = await chatOf(ch, token);
    const messageId = await chat.say({
      type: "interactive",
      content: {
        type: "interactive",
        kind: "buttons",
        body: "Which one?",
        options: [{ id: "o1", title: "5:30" }],
      },
    });
    const card = await chat.say({
      type: "interactive",
      content: {
        type: "interactive",
        kind: "carousel",
        body: "Here",
        cards: [{ fileId: "file_none", body: "Facial", buttons: [{ id: "c1", title: "Book" }] }],
      },
    });
    const { body } = await visit(ch.externalId, token, "GET", "/messages");
    assert.deepEqual(body.messages[0]?.options, [{ id: "o1", title: "5:30" }]);
    assert.deepEqual(body.messages[1]?.cards, [
      { photo: null, text: "Facial", options: [{ id: "c1", title: "Book" }] },
    ]);
    const tap = (m: string, optionId: string) =>
      visit(ch.externalId, token, "POST", "/messages", { id: clientId(), tap: { messageId: m, optionId } });
    assert.equal((await tap(messageId, "o1")).status, 202);
    const saved = await newestEvent();
    assert.deepEqual(saved.message.option, { id: "o1", title: "5:30" });
    assert.equal(saved.message.replyTo, `relay:${messageId}`);
    assert.equal((await tap(card, "c1")).status, 202);
    assert.equal((await tap(messageId, "made-up")).status, 409);
    // Not from another visitor's chat either.
    const other = (await open(ch.externalId)).body.token;
    await chatOf(ch, other);
    const res = await visit(ch.externalId, other, "POST", "/messages", {
      id: clientId(),
      tap: { messageId, optionId: "o1" },
    });
    assert.equal(res.status, 409);
  });

  it("is asked for the details the business wants, before the first message only", async () => {
    const ch = await add({ ask: { name: "required", email: "optional", phone: "optional" } });
    const { token } = (await open(ch.externalId)).body;
    const send = (about?: Json, t = token) =>
      visit(ch.externalId, t, "POST", "/messages", { id: clientId(), text: "Hi", about });
    assert.equal((await send()).body.field, "name");
    assert.equal((await send({ name: "Asha", email: "nope" })).body.field, "email");
    assert.equal((await send({ name: "Asha", phone: "050 123 4567" })).body.field, "phone");
    assert.equal((await send({ name: "Asha", email: "A@B.com", phone: "+971 50 123 4567" })).status, 202);
    assert.deepEqual(
      { ...(await newestEvent()).visitor, id: "" },
      { id: "", name: "Asha", email: "a@b.com", phone: "971501234567" },
    );
    await chatOf(ch, token);
    assert.equal((await send()).status, 202);
    assert.equal((await open(ch.externalId, { token })).body.ask, null);
  });

  it("sends a photo or a PDF, and nothing else", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const upload = (bytes: Uint8Array, name: string, type: string, t = token) => {
      const form = new FormData();
      form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], name, { type }));
      return visit(ch.externalId, t, "POST", "/files", form);
    };
    const pdf = new TextEncoder().encode("%PDF-1.4 test");
    const ok = await upload(pdf, "../plan.pdf", "application/pdf");
    assert.equal(ok.status, 201);
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    assert.equal((await upload(html, "photo.jpg", "image/jpeg")).status, 415, "judged by what's in it");
    assert.equal((await upload(new Uint8Array([0xff, 0xd8, 0xff, 1]), "x.jpg", "image/jpeg")).status, 422);
    const send = (t: string) =>
      visit(ch.externalId, t, "POST", "/messages", { id: clientId(), text: "Here", file: ok.body.file });
    assert.equal((await send(token)).status, 202);
    const { message } = await newestEvent();
    assert.equal(message.type, "document");
    assert.equal((message.file as Json).name, "..plan.pdf");
    // The upload is only its own visitor's.
    assert.equal((await send((await open(ch.externalId)).body.token)).status, 422);
  });

  it("reads the chat: the team's messages turn to read", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const chat = await chatOf(ch, token);
    const first = await chat.say({ type: "text", content: { type: "text", text: "1" } });
    const note = await chat.say({ type: "note", content: { type: "note", text: "n" }, status: "sent" });
    const second = await chat.say({ type: "text", content: { type: "text", text: "2" } });
    await visit(ch.externalId, token, "POST", "/seen", { id: first });
    const status = async (id: string) =>
      (await db.select().from(schema.message).where(eq(schema.message.id, id)))[0]?.status;
    assert.equal(await status(first), "read");
    assert.equal(await status(note), "sent");
    assert.equal(await status(second), "accepted");
  });

  it("is slowed down when sending too much", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const all = await Promise.all(
      Array.from({ length: webchatLimits.visitorMinute + 3 }, () =>
        visit(ch.externalId, token, "POST", "/messages", { id: clientId(), text: "spam" }),
      ),
    );
    assert.ok(all.filter((r) => r.status === 429).length >= 3);
  });
});

describe("live updates for a visitor", () => {
  it("streams only their own chat's news, and shows them as online", async () => {
    const ch = await add();
    const { token } = (await open(ch.externalId)).body;
    const visitorId = token.split(".")[0] as string;
    const hub = createEventHub(ctx.config.REDIS_URL);
    const live = new Hono().route("/api/events/visitor", webchatStreamRoutes(ctx, hub).app);
    const connect = (t: string) =>
      live.request("/api/events/visitor", {
        headers: { authorization: `Bearer ${t}`, "x-relay-chat": ch.externalId },
      });
    assert.equal((await connect("nope")).status, 404);
    const res = await connect(token);
    assert.match(res.headers.get("cache-control") ?? "", /no-transform/, "or a proxy holds it back");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    assert.match(await next(), /event: ready/);
    await ctx.redis.publish(webchatChannel("vsomeoneelse"), '{"type":"message"}');
    await ctx.redis.publish(webchatChannel(visitorId), '{"type":"typing"}');
    assert.match(await next(), /event: typing/);
    assert.equal(await ctx.redis.get(webchatOnlineKey(visitorId)), "1");
    await reader.cancel();
    hub.close();
  });
});
