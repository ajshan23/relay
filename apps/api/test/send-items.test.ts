import assert from "node:assert/strict";
import { after, before, it } from "node:test";

/*
 * Sending a product in a chat, on the local drill database: its photo goes with it, and the whole team can see it
 * in the chat afterwards. An app gets the address of a product's photo, never a redirect with its session.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-items-test-${process.pid}`;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { fileStorage, newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema, storeFile } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_si${T}`;
const branch = `br_si${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
const media = newId("catalogMedia");
let item = "";

async function person(name: string) {
  const email = `${name}.${T}@items.test`;
  const password = "Items-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: user.id,
    role: "owner",
    createdAt: new Date(),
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
const call = async (who: string, method: string, path: string, json?: unknown) => {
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
  await ensureBuiltInRoles(db, org);
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await person("asha");
  await person("ben");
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
  const { type } = (
    await call("asha", "POST", `/catalog/types?branch=${branch}`, { name: "Product", template: "product" })
  ).body;
  const made = await call("asha", "POST", `/catalog/items?branch=${branch}`, {
    typeId: type.id,
    title: "Night guard",
    variants: [{ price: 4800, currency: "INR" }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  item = made.body.item?.id ?? made.body.id;
  const { file } = await storeFile(db, fileStorage(), {
    organizationId: org,
    bytes: new TextEncoder().encode(`photo-${T}`),
    mimeType: "image/jpeg",
    newId: () => newId("storedFile"),
    quota: "enforce",
  });
  await db.insert(schema.catalogMedia).values({
    id: media,
    organizationId: org,
    branchId: branch,
    itemId: item,
    kind: "image",
    mimeType: "image/jpeg",
    fileName: "guard.jpg",
    sizeBytes: 20,
    fileId: file.id,
    status: "ready",
    isPrimary: true,
    position: 0,
  });
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

it("sends a product as a card whose photo the whole team sees in the chat", async () => {
  const sent = await call("asha", "POST", `/conversations/${chat}/send-items`, {
    itemIds: [item],
    action: "book",
  });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const { messages } = (await call("ben", "GET", `/conversations/${chat}/messages`)).body;
  const { content } = messages[0];
  assert.equal(content.kind, "buttons");
  assert.deepEqual(
    content.options.map((o: Any) => o.title),
    ["More details", "Book"],
  );
  const photo = await call("ben", "GET", `/attachments/${content.header.attachmentId}`);
  assert.equal(photo.status, 200);
  assert.equal(photo.type, "image/jpeg");
});

it("gives an app the address of a product's photo, and only inside the branch", async () => {
  const path = `/catalog/media/${media}/file?branch=${branch}`;
  // Kept on this computer: null says "right here".
  assert.deepEqual((await call("ben", "GET", `${path}&link=1`)).body, { url: null });
  assert.equal((await call("ben", "GET", path)).type, "image/jpeg");
});
