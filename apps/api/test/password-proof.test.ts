import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { emailOTP } from "better-auth/plugins";
import { passwordProof } from "../src/modules/auth/password-proof";

/*
 * Signing up with someone else's email must never leave a working password or session behind once the
 * real owner confirms it, while people who set their own password keep it. In memory, with the same
 * sign-in settings as auth.ts.
 */

const EMAIL = "owner@shop.test";
const THEIRS = "attacker-pass-1";
const OWN = "owner-password-1";

function setup(baseURL = "http://localhost:9") {
  const codes: string[] = [];
  const resets: string[] = [];
  const db: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    baseURL,
    secret: "test-only-secret-value-0123456789-abcdef",
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    logger: { disabled: true },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ token }) => void resets.push(token),
    },
    emailVerification: { sendOnSignIn: true, autoSignInAfterVerification: true },
    plugins: [
      passwordProof(),
      emailOTP({
        sendVerificationOnSignUp: true,
        disableSignUp: true,
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: async ({ otp }) => void codes.push(otp),
      }),
    ],
  });

  /** One person's browser: keeps its own cookies. */
  function browser() {
    const jar = new Map<string, string>();
    const call = async (path: string, body?: object) => {
      const res = await auth.handler(
        new Request(`${baseURL}/api/auth${path}`, {
          method: body ? "POST" : "GET",
          headers: {
            "content-type": "application/json",
            origin: baseURL,
            cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
      const set = res.headers.getSetCookie();
      for (const line of set) {
        const pair = line.split(";")[0] ?? "";
        jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
      }
      return { status: res.status, json: await res.json().catch(() => null), set };
    };
    return {
      call,
      signUp: (password: string, email = EMAIL) =>
        call("/sign-up/email", { email, password, name: "Someone" }),
      signIn: async (password: string) => (await call("/sign-in/email", { email: EMAIL, password })).status,
      sendCode: () => call("/email-otp/send-verification-otp", { email: EMAIL, type: "email-verification" }),
      enterCode: () => call("/email-otp/verify-email", { email: EMAIL, otp: codes.at(-1) }),
      /** The phone app's other way in: a code instead of a password. */
      askForCode: (email = EMAIL) => call("/email-otp/send-verification-otp", { email, type: "sign-in" }),
      signInWithCode: (otp = codes.at(-1), email = EMAIL) => call("/sign-in/email-otp", { email, otp }),
      signedIn: async () => !!(await call("/get-session")).json?.user,
    };
  }
  return { browser, codes, resets, db };
}

describe("Passwords set before the email was confirmed", () => {
  it("clears a stranger's password when the owner signs up later and enters the code", async () => {
    const { browser, db } = setup();
    const stranger = browser();
    const owner = browser();
    await stranger.signUp(THEIRS);
    await owner.signUp(OWN);
    await owner.sendCode();
    assert.equal((await owner.enterCode()).status, 200);
    assert.equal(await stranger.signIn(THEIRS), 401);
    assert.equal(await stranger.signedIn(), false);
    assert.equal(await owner.signedIn(), true);
    assert.equal(db.account?.length, 0);
  });

  it("holds even if the stranger keeps trying before the code is entered", async () => {
    const { browser } = setup();
    const stranger = browser();
    const owner = browser();
    await stranger.signUp(THEIRS);
    await owner.signUp(OWN);
    assert.equal(await stranger.signIn(THEIRS), 403);
    await stranger.signUp(THEIRS);
    await owner.sendCode();
    await owner.enterCode();
    assert.equal(await stranger.signIn(THEIRS), 401);
  });

  it("keeps your own password in a normal sign-up", async () => {
    const { browser } = setup();
    const owner = browser();
    await owner.signUp(OWN);
    assert.equal((await owner.enterCode()).status, 200);
    assert.equal(await browser().signIn(OWN), 200);
  });

  it("keeps it when you finish on another device by signing in there", async () => {
    const { browser } = setup();
    await browser().signUp(OWN);
    const phone = browser();
    assert.equal(await phone.signIn(OWN), 403);
    await phone.enterCode();
    assert.equal(await phone.signIn(OWN), 200);
  });

  it("keeps a password chosen through the emailed reset link", async () => {
    const { browser, resets } = setup();
    await browser().signUp(THEIRS);
    const owner = browser();
    await owner.call("/request-password-reset", { email: EMAIL });
    await owner.call("/reset-password", { token: resets.at(-1), newPassword: OWN });
    assert.equal(await owner.signIn(OWN), 403);
    await owner.enterCode();
    assert.equal(await owner.signIn(OWN), 200);
  });

  it("signs out every device after a password reset", async () => {
    const { browser, resets } = setup();
    const laptop = browser();
    await laptop.signUp(OWN);
    await laptop.enterCode();
    assert.equal(await laptop.signedIn(), true);
    const phone = browser();
    await phone.call("/request-password-reset", { email: EMAIL });
    await phone.call("/reset-password", { token: resets.at(-1), newPassword: "another-password-2" });
    assert.equal(await laptop.signedIn(), false);
  });

  it("answers a sign-up the same way whether or not the email has an account", async () => {
    const { browser } = setup("https://relay.test");
    const owner = browser();
    const shape = (r: { status: number; set: string[] }) => [
      r.status,
      r.set.map((s) => s.replace(/=[0-9a-f]{64};/, "=(64);")),
    ];
    const fresh = shape(await owner.signUp(OWN));
    const waiting = shape(await browser().signUp(THEIRS));
    await owner.enterCode();
    const confirmed = shape(await browser().signUp(THEIRS));
    assert.deepEqual(waiting, fresh);
    assert.deepEqual(confirmed, fresh);
    assert.match(String(fresh[1]), /__Host-relay\.password-proof=\(64\);.*HttpOnly/i);
    assert.match(String(fresh[1]), /Secure/);
  });
});

describe("Signing in with an emailed code (the phone app)", () => {
  it("clears a stranger's password when the owner signs in with a code", async () => {
    const { browser } = setup();
    const stranger = browser();
    const owner = browser();
    await stranger.signUp(THEIRS);
    await owner.askForCode();
    assert.equal((await owner.signInWithCode()).status, 200);
    assert.equal(await owner.signedIn(), true);
    assert.equal(await stranger.signIn(THEIRS), 401);
    assert.equal(await stranger.signedIn(), false);
  });

  it("keeps the password of an account whose email was confirmed", async () => {
    const { browser } = setup();
    const owner = browser();
    await owner.signUp(OWN);
    await owner.sendCode();
    await owner.enterCode();
    const phone = browser();
    await phone.askForCode();
    assert.equal((await phone.signInWithCode()).status, 200);
    assert.equal(await browser().signIn(OWN), 200);
  });

  it("never makes an account, and doesn't say that there is none", async () => {
    const { browser, codes, db } = setup();
    await browser().signUp(OWN);
    const known = await browser().askForCode();
    const sent = codes.length;
    const unknown = await browser().askForCode("nobody@else.test");
    assert.deepEqual([unknown.status, unknown.json], [known.status, known.json]);
    assert.equal(codes.length, sent);
    assert.equal((await browser().signInWithCode("123456", "nobody@else.test")).status, 400);
    assert.equal(db.user?.length, 1);
  });
});
