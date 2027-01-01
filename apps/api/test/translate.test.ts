import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, it } from "node:test";

/*
 * Translating a chat, on the local drill database, with a stand-in for the AI on this computer: kept in the message,
 * one credit per chat and day, and only for who may reply.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-translate-test-${process.pid}`;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

/** Speaks OpenAI's Responses API: turns every message into capitals, and what is in English already is "same". */
let asks = 0;
let broken = false;
const ai = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  asks++;
  if (broken)
    return void res.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"no"}}');
  const body = JSON.parse(raw);
  const ask = JSON.stringify(body.input);
  const tool = body.tools[0].name;
  const words = [...ask.matchAll(/<message number=\\?"(\d+)\\?">(.*?)<\/message>/g)];
  const input =
    tool === "save_translations"
      ? {
          messages: words.map(([, n, text]) => ({
            number: Number(n),
            language: text === "ok" ? "English" : "Malayalam",
            same: text === "ok",
            text: text === "ok" ? "" : text?.toUpperCase(),
          })),
        }
      : {
          language: "Malayalam",
          same: false,
          text: /<reply>(.*?)<\/reply>/.exec(ask)?.[1]?.replace("4,500", "5,400"),
        };
  res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({
      id: "r1",
      created_at: 1,
      model: body.model,
      output: [
        {
          type: "function_call",
          id: "f1",
          call_id: "c1",
          name: tool,
          arguments: JSON.stringify(input),
          status: "completed",
        },
      ],
      usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 0 } },
    }),
  );
});
await new Promise<void>((r) => ai.listen(0, "127.0.0.1", r));
process.env.OPENAI_API_KEY = "test";
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(ai.address() as AddressInfo).port}`;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.CLOUD_APIKEY;

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_tr${T}`;
const branch = `br_tr${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@translate.test`;
  const password = "Translate-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: user.id,
    role: roleId ? "member" : "owner",
    createdAt: new Date(),
  });
  if (roleId)
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId: org,
      userId: user.id,
      roleId,
      allBranches: true,
      branchIds: [],
      allNumbers: true,
      numberIds: [],
    });
  const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({
    body: { organizationId: org },
    headers: new Headers({ cookie }),
  });
  cookies[name] = cookie;
}

// biome-ignore lint/suspicious/noExplicitAny: answers of several routes
type Any = any;
const call2 = async (who: string, method: string, path: string, json?: unknown) => {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { cookie: cookies[who] as string, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, type, body: (type.includes("json") ? await res.json() : null) as Any };
};

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Si", slug: org, createdAt: new Date() });
  const roles = await ensureBuiltInRoles(db, org);
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await person("asha");
  await person("ben");
  await person("viewer", roles.viewer.id);
  const channel = newId("channelAccount");
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    branchId: branch,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Main",
    credentials: "test",
    status: "active",
  });
  const contactId = newId("contact");
  await db.insert(schema.contact).values({ id: contactId, organizationId: org, branchId: branch, name: "P" });
  const identity = newId("contactIdentity");
  await db.insert(schema.contactIdentity).values({
    id: identity,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: "whatsapp",
    scope: "test",
    externalId: `p${T}`,
  });
  await db.insert(schema.conversation).values({
    id: chat,
    organizationId: org,
    branchId: branch,
    channelAccountId: channel,
    contactId,
    contactIdentityId: identity,
    windowExpiresAt: new Date(Date.now() + 3600_000),
  });
});
after(async () => {
  ai.close();
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

const say = async (text: string, over: Partial<typeof schema.message.$inferInsert> = {}) => {
  const id = newId("message");
  const [c] = await db
    .select({ channel: schema.conversation.channelAccountId })
    .from(schema.conversation)
    .where(eq(schema.conversation.id, chat));
  await db.insert(schema.message).values({
    id,
    organizationId: org,
    conversationId: chat,
    channelAccountId: c?.channel ?? "",
    direction: "inbound",
    senderType: "contact",
    type: "text",
    content: { type: "text", text },
    status: "received",
    sentAt: new Date(),
    ...over,
  });
  return id;
};
const translate = (who: string, messageIds: string[], to = "en") =>
  call2(who, "POST", `/conversations/${chat}/translate`, { messageIds, to });
const credits = async () =>
  (await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.organizationId, org))).map(
    (u) => u.credits,
  );

it("has nothing to go by before they wrote", async () => {
  const res = await call2("asha", "POST", `/conversations/${chat}/translate-reply`, { text: "Hi" });
  assert.equal(res.body.error, "no_language");
  assert.equal(asks, 0);
});

it("translates what they wrote, keeps it for the team, and asks for it once", async () => {
  const hello = await say("njan nale varam");
  const ok = await say("ok");
  const photo = await say("", { type: "image", content: { type: "image", caption: "ithu nokku" } });
  const sticker = await say("", { type: "sticker", content: { type: "sticker" } });
  const first = await translate("asha", [photo, hello, ok, sticker]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.translations, {
    [hello]: { text: "NJAN NALE VARAM", language: "Malayalam" },
    [ok]: { text: null, language: "English" },
    [photo]: { text: "ITHU NOKKU", language: "Malayalam" },
  });
  assert.equal(asks, 1);
  const again = await translate("ben", [hello, ok, photo]);
  assert.deepEqual(again.body, first.body);
  assert.equal(asks, 1);
  // The message itself is as it was.
  const { messages } = (await call2("ben", "GET", `/conversations/${chat}/messages`)).body;
  const kept = messages.find((x: Any) => x.id === hello);
  assert.equal(kept.content.text, "njan nale varam");
  assert.equal(kept.content.translations.en.text, "NJAN NALE VARAM");
});

it("costs one credit a day for a chat", async () => {
  const more = await say("evide aanu");
  await translate("asha", [more]);
  await translate("asha", [more], "hi");
  assert.equal(asks, 3);
  assert.deepEqual((await credits()).sort(), [0, 0, 1]);
  const [row] = await db.select().from(schema.message).where(eq(schema.message.id, more));
  assert.deepEqual(Object.keys((row?.content as Any)?.translations ?? {}).sort(), ["en", "hi"]);
});

it("turns a reply into their language, and says when a number changed", async () => {
  const reply = (text: string) => call2("asha", "POST", `/conversations/${chat}/translate-reply`, { text });
  assert.deepEqual((await reply("See you at 6")).body, {
    language: "Malayalam",
    text: null,
    sameNumbers: true,
  });
  const price = (await reply("It costs 4,500")).body;
  assert.equal(price.text, "It costs 5,400");
  assert.equal(price.sameNumbers, false);
  const { messages } = (await call2("ben", "GET", `/conversations/${chat}/messages`)).body;
  assert.ok(
    messages.every((x: Any) => x.direction === "inbound"),
    "nothing was sent",
  );
});

it("isn't for who may only look, for a language we don't know, or without credits", async () => {
  const id = await say("enthaanu");
  assert.equal((await translate("viewer", [id])).status, 403);
  assert.equal((await translate("asha", [id], "xx")).status, 422);
  await db.insert(schema.aiCreditAllowance).values({ organizationId: org, monthlyCredits: 1 });
  const none = await translate("asha", [id]);
  assert.equal(none.status, 402);
  await db.delete(schema.aiCreditAllowance).where(eq(schema.aiCreditAllowance.organizationId, org));
  // What was translated before is still there to read.
  broken = true;
  const res = await translate("asha", [id]);
  broken = false;
  assert.equal(res.status, 502);
});
