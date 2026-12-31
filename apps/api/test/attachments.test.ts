import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, describe, it } from "node:test";

/*
 * Recordings for the phone app, on the local drill database: WhatsApp's Ogg/Opus voice notes come out as AAC,
 * which every phone plays, `?link=1` says where a file is without a redirect, and strangers get neither.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-attachments-test-${process.pid}`;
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
const org = `org_at${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const ids: Record<string, string> = {};

const ffmpeg = (...args: string[]) =>
  new Uint8Array(
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", ...args, "pipe:1"], {
      maxBuffer: 5_000_000,
    }),
  );
const tone = ["-f", "lavfi", "-i", "sine=frequency=440:duration=1"];

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "At", slug: `at-${T}`, createdAt: new Date() });
  await ensureBuiltInRoles(db, org);
  for (const name of ["asha", "other"]) {
    const email = `${name}.${T}@attachments.test`;
    const password = "Attachment-test-1234";
    const { user } = await auth.api.signUpEmail({ body: { email, password, name } });
    users.push(user.id);
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
    await db
      .insert(schema.member)
      .values({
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
    await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
    cookies[name] = cookie;
  }
  const files = {
    voice: ["audio/ogg; codecs=opus", ffmpeg(...tone, "-c:a", "libopus", "-f", "ogg")],
    mp3: ["audio/mpeg", ffmpeg(...tone, "-f", "mp3")],
    broken: ["audio/ogg", new TextEncoder().encode("not a recording")],
  } as const;
  for (const [name, [mimeType, bytes]] of Object.entries(files)) {
    const { file } = await storeFile(db, fileStorage(), {
      organizationId: org,
      bytes,
      mimeType,
      newId: () => newId("storedFile"),
      quota: "enforce",
    });
    ids[name] = newId("attachment");
    await db.insert(schema.attachment).values({
      id: ids[name],
      organizationId: org,
      uploadedByUserId: users[0],
      kind: "audio",
      mimeType,
      fileName: name === "voice" ? "voice-note.ogg" : name,
      sizeBytes: bytes.byteLength,
      fileId: file.id,
      storageKey: file.storageKey,
      status: "stored",
    });
  }
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

const get = (name: string, query = "", who = "asha") =>
  app.request(`/api/attachments/${ids[name]}${query}`, { headers: { cookie: cookies[who] as string } });
const head = async (res: Response) =>
  String.fromCharCode(...new Uint8Array(await res.arrayBuffer()).slice(0, 12));

describe("recordings on a phone", () => {
  it("gives a voice note as AAC, the same one the second time, and leaves the original", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await get("voice", "?play=1");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "audio/mp4");
      assert.match(res.headers.get("content-disposition") ?? "", /"voice-note\.m4a"/);
      assert.match(await head(res), /ftyp/);
    }
    assert.match(await head(await get("voice")), /^OggS/);
    // It isn't a preview: the website would show it as a picture.
    const [file] = await db
      .select({ previewKey: schema.storedFile.previewKey })
      .from(schema.storedFile)
      .innerJoin(schema.attachment, eq(schema.attachment.fileId, schema.storedFile.id))
      .where(eq(schema.attachment.id, ids.voice as string));
    assert.equal(file?.previewKey, null);
  });

  it("leaves alone what phones play already", async () => {
    assert.equal((await get("mp3", "?play=1")).headers.get("content-type"), "audio/mpeg");
  });

  it("says so when a recording can't be read", async () => {
    const res = await get("broken", "?play=1");
    assert.equal(res.status, 422);
    assert.equal(((await res.json()) as { error: string }).error, "voice_unreadable");
  });

  it("answers ?link=1 with where the file is: null means right here", async () => {
    assert.deepEqual(await (await get("voice", "?play=1&link=1")).json(), { url: null });
  });

  it("gives an unsent upload to nobody else", async () => {
    for (const query of ["", "?play=1", "?link=1"])
      assert.equal((await get("voice", query, "other")).status, 404);
  });
});
