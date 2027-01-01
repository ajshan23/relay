import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * Starring a message and sending one on, on the local drill database: stars are the team's, in the chats each of
 * them can see; a file goes on to another chat without being uploaded again, and a note never does.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-stars-test-${process.pid}`;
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
const org = `org_sf${T}`;
const elsewhere = `org_sx${T}`;
const branch = `br_sf${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chats: Record<string, string> = {};
const said: Record<string, string> = {};

async function person(name: string, organizationId: string, viewerRole?: string) {
  const email = `${name}.${T}@stars.test`;
  const password = "Stars-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db
    .insert(schema.member)
    .values({
      id: newId("member"),
      organizationId,
      userId: user.id,
      role: viewerRole ? "member" : "owner",
      createdAt: new Date(),
    });
  if (viewerRole)
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId,
      userId: user.id,
      roleId: viewerRole,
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
  await auth.api.setActiveOrganization({ body: { organizationId }, headers: new Headers({ cookie }) });
  cookies[name] = cookie;
}

async function chat(name: string, type: "whatsapp" | "email") {
  const channelAccountId = newId("channelAccount");
  await db.insert(schema.channelAccount).values({
    id: channelAccountId,
    organizationId: org,
    branchId: branch,
    type,
    externalId: `${type}-${name}-${T}`,
    displayName: name,
    provider: type === "email" ? "email" : "meta",
    credentials: "test",
    status: "active",
  });
  const contactId = newId("contact");
  await db.insert(schema.contact).values({ id: contactId, organizationId: org, branchId: branch, name });
  const contactIdentityId = newId("contactIdentity");
  await db.insert(schema.contactIdentity).values({
    id: contactIdentityId,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: type,
    scope: "test",
    externalId: `${name}-${T}`,
    profileName: name,
  });
  chats[name] = newId("conversation");
  await db.insert(schema.conversation).values({
    id: chats[name],
    organizationId: org,
    branchId: branch,
    channelAccountId,
    contactId,
    contactIdentityId,
    windowExpiresAt: new Date(Date.now() + 3600_000),
  });
  return channelAccountId;
}

async function say(key: string, chatName: string, channelAccountId: string, type: string, content: object) {
  said[key] = newId("message");
  await db.insert(schema.message).values({
    id: said[key],
    organizationId: org,
    conversationId: chats[chatName] as string,
    channelAccountId,
    direction: type === "note" ? "outbound" : "inbound",
    senderType: type === "note" ? "user" : "contact",
    type,
    content: { type, ...content },
    status: "received",
    sentAt: new Date(),
  });
}

before(async () => {
  for (const id of [org, elsewhere]) {
    await db.insert(schema.organization).values({ id, name: "Sf", slug: id, createdAt: new Date() });
    await ensureBuiltInRoles(db, id);
  }
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Kochi", slug: "kochi" });
  await person("asha", org);
  await person("ben", org);
  await person("stranger", elsewhere);
  await person("viewer", org, (await ensureBuiltInRoles(db, org)).viewer.id);
  const from = await chat("Priya", "whatsapp");
  await chat("Sam", "whatsapp");
  await chat("Mail", "email");
  await say("text", "Priya", from, "text", { text: "The gate code is 4411" });
  await say("note", "Priya", from, "note", { text: "Owes us money" });
  await say("photo", "Priya", from, "image", { caption: "My x-ray" });
  await say("voice", "Priya", from, "audio", { voice: true, transcriptSeconds: 7 });
  await say("odd", "Priya", from, "document", {});
  for (const [key, kind, mimeType] of [
    ["photo", "image", "image/jpeg"],
    ["voice", "audio", "audio/ogg; codecs=opus"],
    ["odd", "document", "application/x-thing"],
  ] as const) {
    const { file } = await storeFile(db, fileStorage(), {
      organizationId: org,
      bytes: new TextEncoder().encode(`${key}-${T}`),
      mimeType,
      newId: () => newId("storedFile"),
      quota: "enforce",
    });
    await db.insert(schema.attachment).values({
      id: newId("attachment"),
      organizationId: org,
      messageId: said[key] as string,
      kind,
      mimeType,
      fileName: key === "odd" ? "thing.bin" : null,
      sizeBytes: 20,
      fileId: file.id,
      storageKey: file.storageKey,
      status: "stored",
    });
  }
});
after(async () => {
  for (const id of [org, elsewhere])
    await db.delete(schema.organization).where(eq(schema.organization.id, id));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

// biome-ignore lint/suspicious/noExplicitAny: answers of several routes
type Any = any;
const call = async (who: string, method: string, path: string, json?: unknown) => {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { cookie: cookies[who] as string, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Any };
};
const starred = async (who: string, query = "") =>
  (await call(who, "GET", `/stars${query}`)).body.stars.map((s: Any) => s.id);

describe("stars", () => {
  const seen = async (who: string) =>
    (await call(who, "GET", `/conversations/${chats.Priya}/messages`)).body.messages.find(
      (x: Any) => x.id === said.text,
    ).starred;

  it("are the whole team's", async () => {
    assert.equal(await seen("ben"), false);
    assert.equal((await call("asha", "PUT", `/stars/${said.text}`)).status, 200);
    assert.equal(await seen("ben"), true);
    assert.deepEqual(await starred("ben"), [said.text]);
  });

  it("say what was starred, and in which chat", async () => {
    const { stars } = (await call("asha", "GET", `/stars?branch=${branch}`)).body;
    assert.equal(stars[0].preview.text, "The gate code is 4411");
    assert.deepEqual(stars[0].chat, {
      id: chats.Priya,
      kind: "direct",
      channelType: "whatsapp",
      title: "Priya",
    });
  });

  it("come newest first, for one chat or all, a page at a time", async () => {
    await call("asha", "PUT", `/stars/${said.photo}`);
    assert.deepEqual(await starred("asha"), [said.photo, said.text]);
    assert.deepEqual(await starred("asha", `?before=${said.photo}`), [said.text]);
    assert.deepEqual(await starred("asha", `?chat=${chats.Sam}`), []);
    assert.deepEqual(await starred("asha", `?chat=${chats.Priya}`), [said.photo, said.text]);
  });

  it("can be taken back by a teammate", async () => {
    await call("ben", "DELETE", `/stars/${said.photo}`);
    assert.deepEqual(await starred("asha"), [said.text]);
  });

  it("are seen but not changed by somebody who can only read", async () => {
    assert.deepEqual(await starred("viewer"), [said.text]);
    assert.equal((await call("viewer", "PUT", `/stars/${said.photo}`)).status, 403);
    assert.equal((await call("viewer", "DELETE", `/stars/${said.text}`)).status, 403);
    assert.deepEqual(await starred("asha"), [said.text]);
  });

  it("aren't for strangers", async () => {
    assert.equal((await call("stranger", "PUT", `/stars/${said.text}`)).status, 404);
    assert.equal((await call("stranger", "DELETE", `/stars/${said.text}`)).status, 404);
    assert.deepEqual(await starred("stranger", `?chat=${chats.Priya}`), []);
  });
});

describe("sending a file on", () => {
  const copy = (message: string, to: string, who = "asha") =>
    call(who, "POST", "/uploads/copy", { messageId: said[message], conversationId: chats[to] });

  it("is ready to send in the other chat, without the bytes again", async () => {
    const { status, body } = await copy("photo", "Sam");
    assert.equal(status, 201);
    assert.equal(body.upload.kind, "image");
    const [row] = await db.select().from(schema.attachment).where(eq(schema.attachment.id, body.upload.id));
    const [first] = await db
      .select()
      .from(schema.attachment)
      .where(eq(schema.attachment.messageId, said.photo as string));
    assert.equal(row?.messageId, null);
    assert.equal(row?.fileId, first?.fileId);
    const sent = await call("asha", "POST", `/conversations/${chats.Sam}/messages`, {
      uploadId: body.upload.id,
      text: "My x-ray",
      forwarded: true,
    });
    assert.equal(sent.status, 201);
    await call("asha", "POST", `/conversations/${chats.Sam}/messages`, { text: "An ordinary one" });
    const { messages } = (await call("asha", "GET", `/conversations/${chats.Sam}/messages`)).body;
    assert.deepEqual(
      messages.map((x: Any) => x.forwarded),
      [true, false],
    );
  });

  it("keeps a voice message a voice message", async () => {
    const { body } = await copy("voice", "Sam");
    assert.deepEqual([body.upload.kind, body.upload.voice, body.upload.seconds], ["audio", true, 7]);
  });

  it("goes by what the other channel takes", async () => {
    assert.equal((await copy("odd", "Sam")).body.error, "unsupported_file");
    assert.equal((await copy("odd", "Mail")).body.upload.kind, "document");
  });

  it("is the one that was named, of this message only", async () => {
    const files = await db
      .select()
      .from(schema.attachment)
      .where(eq(schema.attachment.messageId, said.photo as string));
    const ask = (attachmentId: string, key: string) =>
      call("asha", "POST", "/uploads/copy", {
        messageId: said[key],
        conversationId: chats.Sam,
        attachmentId,
      });
    assert.equal((await ask(files[0]?.id as string, "photo")).status, 201);
    assert.equal((await ask(files[0]?.id as string, "voice")).body.error, "not_ready");
  });

  it("is never a note, nor for strangers, nor without a file", async () => {
    assert.equal((await copy("note", "Sam")).status, 404);
    assert.equal((await copy("photo", "Sam", "stranger")).status, 404);
    assert.equal((await copy("text", "Sam")).body.error, "not_ready");
  });
});
