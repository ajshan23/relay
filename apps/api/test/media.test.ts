import assert from "node:assert/strict";
import { after, before, it } from "node:test";

/*
 * All photos, files and links of a chat or a customer, on the local drill database: each in its own list, a page at
 * a time, from the chats the person sees.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-media-test-${process.pid}`;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_me${T}`;
const branch = `br_me${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@media.test`;
  const password = "Media-test-1234";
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
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

let minute = 0;
const say = async (
  type: string,
  content: object,
  files: Partial<typeof schema.attachment.$inferInsert>[] = [],
  over: Partial<typeof schema.message.$inferInsert> = {},
) => {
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
    type,
    content: { type, ...content },
    status: "received",
    sentAt: new Date(Date.now() - 86_400_000 + minute++ * 60_000),
    ...over,
  });
  for (const f of files)
    await db.insert(schema.attachment).values({
      id: newId("attachment"),
      organizationId: org,
      messageId: id,
      kind: type,
      mimeType: "image/jpeg",
      status: "stored",
      ...f,
    });
  return id;
};
const list = async (who: string, rest: string) => (await call2(who, "GET", `/media?${rest}`)).body;

it("puts photos and videos, files, and links in lists of their own", async () => {
  const photo = await say("image", { caption: "see https://lumen.test/x-ray." }, [{}]);
  const video = await say("video", {}, [{ mimeType: "video/mp4" }], {
    direction: "outbound",
    status: "read",
  });
  const pdf = await say("document", {}, [
    { mimeType: "application/pdf", fileName: "bill.pdf", sizeBytes: 9 },
  ]);
  await say("audio", { voice: true }, [{ mimeType: "audio/ogg" }]);
  await say("sticker", {}, [{ mimeType: "image/webp" }]);
  await say("image", {}, [{ status: "pending" }]);
  await say("image", {}, [{}], { direction: "outbound", status: "failed" });
  await say("note", { text: "https://secret.test only for us" });
  const mail = await say("email", { text: "Two files" }, [
    { mimeType: "image/png", fileName: "front.png" },
    { mimeType: "application/pdf", fileName: "offer.pdf" },
    { mimeType: "image/png", fileName: null },
  ]);
  const two = await say("text", { text: "https://a.test/1 or https://b.test/2, and again https://a.test/1" });

  const photos = await list("asha", `chat=${chat}`);
  assert.deepEqual(
    photos.items.map((x: Any) => [x.messageId, x.kind, x.ours]),
    [
      [mail, "photo", false],
      [video, "video", true],
      [photo, "photo", false],
    ],
  );
  const files = await list("asha", `chat=${chat}&show=files`);
  assert.deepEqual(
    files.items.map((x: Any) => [x.messageId, x.words]),
    [
      [mail, "offer.pdf"],
      [pdf, "bill.pdf"],
    ],
  );
  const links = await list("asha", `chat=${chat}&show=links`);
  assert.deepEqual(
    links.items.map((x: Any) => [x.messageId, x.url]),
    [
      [two, "https://a.test/1"],
      [two, "https://b.test/2"],
      [photo, "https://lumen.test/x-ray"],
    ],
  );
  assert.equal(links.items[2].words, "see .");
});

it("finds them by customer too, and goes on page by page", async () => {
  const [conv] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, chat));
  for (let i = 0; i < 62; i++) await say("image", {}, [{}]);
  const first = await list("asha", `contact=${conv?.contactId}`);
  assert.equal(first.items.length, 60);
  const next = await list("asha", `contact=${conv?.contactId}&before=${first.nextBefore}`);
  assert.equal(next.items.length, 5);
  assert.equal(next.nextBefore, null);
  assert.equal(new Set([...first.items, ...next.items].map((x: Any) => x.id)).size, 65);
});

it("gives nothing from chats a person doesn't see, and wants to know which", async () => {
  const stranger = await call2("asha", "GET", "/media?chat=conv_other");
  assert.deepEqual(stranger.body.items, []);
  assert.equal((await call2("asha", "GET", "/media")).status, 422);
  assert.equal((await list("viewer", `chat=${chat}`)).items.length, 60);
});
