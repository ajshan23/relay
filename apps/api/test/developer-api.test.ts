import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

/*
 * The developer API end to end, on the local drill database and an in-process fake Meta (never real
 * data or Meta): keys are made, shown once and revoked; sends pass through with the number's own token
 * and Meta's answer unchanged; a key works for its own number only; sent messages land in the chat,
 * with login codes hidden.
 * Run: npx tsx --env-file=../../.env --test test/developer-api.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(
  process.env.DATABASE_URL,
  /localhost|127\.0\.0\.1/,
  "developer API tests only run on a local database",
);

// Fake Meta: records each call and answers like the Cloud API.
type Seen = { method: string; url: string; auth: string; body: string; contentType: string };
const seen: Seen[] = [];
let wamidCount = 0;
const meta = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => {
    body += d;
  });
  req.on("end", () => {
    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers.authorization ?? "",
      body,
      contentType: req.headers["content-type"] ?? "",
    });
    res.setHeader("content-type", "application/json");
    if (req.url?.includes("/message_templates")) {
      res.end(JSON.stringify({ data: [{ name: "login_code", status: "APPROVED" }], paging: {} }));
      return;
    }
    if (req.url?.endsWith("/media")) {
      res.end(JSON.stringify({ id: "media_123" }));
      return;
    }
    const parsed = JSON.parse(body || "{}") as { to?: string; status?: string };
    if (parsed.to === "0000000000") {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: {
            message: "(#131030) Recipient phone number not in allowed list",
            code: 131030,
            type: "OAuthException",
          },
        }),
      );
      return;
    }
    if (parsed.status === "read") {
      res.end(JSON.stringify({ success: true }));
      return;
    }
    wamidCount++;
    res.end(
      JSON.stringify({
        messaging_product: "whatsapp",
        contacts: [{ input: parsed.to, wa_id: parsed.to }],
        messages: [{ id: `wamid.TEST${Date.now()}${wamidCount}` }],
      }),
    );
  });
});
await new Promise<void>((r) => meta.listen(0, "127.0.0.1", r));
process.env.META_GRAPH_URL = `http://127.0.0.1:${(meta.address() as AddressInfo).port}`;

const { encryptSecret, env, newId, authContent } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, and, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_dev${T}`;
const branch = `br_dev${T}`;
const number = `ch_dev${T}`;
const other = `ch_dev2${T}`;
const phoneId = `pn${T}`;
const wabaId = `waba${T}`;
const META_TOKEN = `meta-token-${T}`;
const PASSWORD = "Dev-api-test-1234";
let userId = "";
let cookie = "";
let secret = "";
let keyId = "";

const session = async (method: string, path: string, json?: unknown) => {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { cookie, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
};

const graph = async (path: string, json?: unknown, key = secret, method = "POST") => {
  const res = await app.request(`/api/graph${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Developer API test", slug: `dev-api-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Marina", slug: `m-${T}`, timezone: "Asia/Dubai" });
  const credentials = encryptSecret({ accessToken: META_TOKEN }, env().CHANNEL_SECRET_KEY ?? "");
  await db.insert(schema.channelAccount).values([
    {
      id: number,
      organizationId: org,
      type: "whatsapp",
      provider: "meta",
      externalId: phoneId,
      displayName: "Front desk",
      displayPhone: "+971 4 000 0000",
      credentials,
      providerMeta: { wabaId },
      status: "active",
      branchId: branch,
    },
    {
      id: other,
      organizationId: org,
      type: "whatsapp",
      provider: "meta",
      externalId: `pn2${T}`,
      displayName: "Sales",
      credentials,
      providerMeta: { wabaId },
      status: "active",
      branchId: branch,
    },
  ]);
  await ensureBuiltInRoles(db, org);
  // An authentication template Relay knows (the code must never be stored).
  await db.insert(schema.messageTemplate).values({
    id: newId("template"),
    organizationId: org,
    name: "Login code",
    slug: "login_code",
    language: "en",
    purpose: "login",
    content: authContent({ securityNote: true, expiresInMinutes: 10, buttonText: "Copy code" }),
    variables: [{ name: "code", example: "123456" }],
  });
  // And an ordinary one with a named detail.
  await db.insert(schema.messageTemplate).values({
    id: newId("template"),
    organizationId: org,
    name: "Order ready",
    slug: "order_ready",
    language: "en",
    purpose: "updates",
    content: { header: null, body: "Hi {{first_name}}, your order is ready.", footer: null, buttons: [] },
    variables: [{ name: "first_name", example: "Sara" }],
  });

  const email = `owner.${T}@devapi.test`;
  const r = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: `Owner ${T}` } });
  userId = r.user.id;
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId, role: "owner", createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  cookie = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""])
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  if (userId) await db.delete(schema.user).where(eq(schema.user.id, userId));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  meta.close();
  process.exit(0);
});

async function sentMessage(wamid: string) {
  const [m] = await db
    .select()
    .from(schema.message)
    .where(and(eq(schema.message.channelAccountId, number), eq(schema.message.externalId, wamid)));
  return m;
}

describe("developer API", () => {
  it("makes a key, shows it once and lists it without the secret", async () => {
    const made = await session("POST", "/developers/keys", {
      channelAccountId: number,
      name: "Website codes",
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    secret = made.body.secret as string;
    keyId = (made.body.key as { id: string }).id;
    assert.match(secret, /^rly_live_[0-9A-Za-z]{40}$/);
    const list = await session("GET", "/developers/keys");
    assert.equal(list.status, 200);
    const keys = list.body.keys as { id: string; prefix: string; phoneNumberId: string }[];
    assert.equal(keys.length, 1);
    assert.equal(keys[0]?.phoneNumberId, phoneId);
    assert.ok(secret.startsWith(keys[0]?.prefix ?? "x"));
    assert.ok(!JSON.stringify(list.body).includes(secret), "the list never contains the key");
    const [row] = await db.select().from(schema.apiKey).where(eq(schema.apiKey.id, keyId));
    assert.notEqual(row?.hash, secret, "only a hash is stored");
  });

  it("sends a text with the number's own Meta token and returns Meta's answer as it is", async () => {
    seen.length = 0;
    const res = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "971501112233",
      type: "text",
      text: { body: "Your order shipped" },
    });
    assert.equal(res.status, 200);
    const wamid = (res.body.messages as { id: string }[])[0]?.id ?? "";
    assert.match(wamid, /^wamid\.TEST/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.auth, `Bearer ${META_TOKEN}`, "Meta gets the number's token, not the Relay key");
    assert.equal(seen[0]?.url, `/v23.0/${phoneId}/messages`, "the app's API version is kept");
    assert.equal(JSON.parse(seen[0]?.body ?? "{}").text.body, "Your order shipped");

    const m = await sentMessage(wamid);
    assert.ok(m, "saved in the inbox");
    assert.equal(m.senderType, "system");
    assert.equal(m.status, "accepted");
    assert.equal((m.content as { text?: string }).text, "Your order shipped");
    assert.deepEqual((m.content as { api?: unknown }).api, { keyId, keyName: "Website codes" });
    const [chat] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, m.conversationId));
    assert.equal(chat?.status, "closed", "a chat the API starts waits closed until the customer replies");
    assert.equal(chat?.assignedUserId, null);
    const [contact] = await db
      .select()
      .from(schema.contact)
      .where(eq(schema.contact.id, chat?.contactId ?? ""));
    assert.equal(contact?.phone, "971501112233");
    assert.equal(contact?.source, "api");

    const thread = await session("GET", `/conversations/${m.conversationId}/messages`);
    assert.equal(thread.status, 200, JSON.stringify(thread.body));
    const shown = (thread.body.messages as { id: string; sender: { kind: string; name: string } }[]).find(
      (x) => x.id === m.id,
    );
    assert.deepEqual(shown?.sender.kind, "api");
    assert.equal(shown?.sender.name, "API · Website codes");
  });

  it("sends a login code, and the code is never stored", async () => {
    const res = await graph(`/v21.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "971501112233",
      type: "template",
      template: {
        name: "login_code",
        language: { code: "en" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "482913" }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "482913" }] },
        ],
      },
    });
    assert.equal(res.status, 200);
    const m = await sentMessage((res.body.messages as { id: string }[])[0]?.id ?? "");
    assert.ok(m);
    assert.equal(m.type, "template");
    assert.ok(!JSON.stringify(m.content).includes("482913"), "the code isn't in the saved message");
    assert.match((m.content as { body: string }).body, /•{6} is your verification code/);
    const [chat] = await db
      .select({ preview: schema.conversation.lastMessagePreview })
      .from(schema.conversation)
      .where(eq(schema.conversation.id, m.conversationId));
    assert.ok(!JSON.stringify(chat?.preview).includes("482913"), "nor in the chat list preview");
  });

  it("fills a known template's details, and keeps none for one Relay doesn't know", async () => {
    const known = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "971509998877",
      type: "template",
      template: {
        name: "order_ready",
        language: { code: "en" },
        components: [
          { type: "body", parameters: [{ type: "text", parameter_name: "first_name", text: "Sara" }] },
        ],
      },
    });
    const k = await sentMessage((known.body.messages as { id: string }[])[0]?.id ?? "");
    assert.equal((k?.content as { body: string }).body, "Hi Sara, your order is ready.");

    const unknown = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "971509998877",
      type: "template",
      template: {
        name: "made_elsewhere",
        language: { code: "en_US" },
        components: [{ type: "body", parameters: [{ type: "text", text: "771122" }] }],
      },
    });
    const u = await sentMessage((unknown.body.messages as { id: string }[])[0]?.id ?? "");
    assert.ok(u);
    assert.ok(!JSON.stringify(u.content).includes("771122"));
    assert.equal(k?.conversationId, u.conversationId, "same person, same chat");
  });

  it("passes read receipts through without adding a message", async () => {
    const before = (await db.select().from(schema.message).where(eq(schema.message.organizationId, org)))
      .length;
    const res = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.SOMETHING",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { success: true });
    const after = (await db.select().from(schema.message).where(eq(schema.message.organizationId, org)))
      .length;
    assert.equal(after, before);
  });

  it("returns Meta's own error with Meta's status", async () => {
    const res = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "0000000000",
      type: "text",
      text: { body: "hi" },
    });
    assert.equal(res.status, 400);
    assert.equal((res.body.error as { code: number }).code, 131030);
  });

  it("lists templates and uploads media for its own account", async () => {
    seen.length = 0;
    const t = await graph(`/v23.0/${wabaId}/message_templates?limit=5`, undefined, secret, "GET");
    assert.equal(t.status, 200);
    assert.equal(seen[0]?.url, `/v23.0/${wabaId}/message_templates?limit=5`);

    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("file", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), "a.png");
    const up = await app.request(`/api/graph/v23.0/${phoneId}/media`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      body: form,
    });
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { id: "media_123" });
    assert.match(seen[1]?.contentType ?? "", /^multipart\/form-data; boundary=/);
    assert.equal(seen[1]?.auth, `Bearer ${META_TOKEN}`);
  });

  it("refuses another number, a wrong key and unknown paths in Meta's error shape", async () => {
    const otherNumber = await graph(`/v23.0/pn2${T}/messages`, {
      messaging_product: "whatsapp",
      to: "1",
      type: "text",
    });
    assert.equal(otherNumber.status, 400);
    assert.equal((otherNumber.body.error as { code: number }).code, 100);
    const bad = await graph(`/v23.0/${phoneId}/messages`, { to: "1" }, "rly_live_nope");
    assert.equal(bad.status, 401);
    assert.equal((bad.body.error as { code: number }).code, 190);
    const meta = await graph(`/v23.0/${phoneId}/messages`, { to: "1" }, "EAAG-a-meta-token");
    assert.equal(meta.status, 401);
    const odd = await graph(`/v23.0/${phoneId}/whatsapp_business_profile`, undefined, secret, "GET");
    assert.equal(odd.status, 400);
    assert.equal((odd.body.error as { type: string }).type, "GraphMethodException");
  });

  it("stops working once revoked", async () => {
    const del = await session("DELETE", `/developers/keys/${keyId}`);
    assert.equal(del.status, 204);
    const res = await graph(`/v23.0/${phoneId}/messages`, {
      messaging_product: "whatsapp",
      to: "971501112233",
      type: "text",
      text: { body: "hi" },
    });
    assert.equal(res.status, 401);
  });
});
