import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { parseCookies } from "better-auth/cookies";

/*
 * Anyone can sign up with anyone's email; only the code sent to it proves who owns it. Without this,
 * a stranger could sign up first with your email and their own password, wait for you to sign up and
 * enter the code, and then get in with that password.
 *
 * So a password set before the email was confirmed is kept only if the browser entering the code has
 * also typed that password (at sign-up or sign-in). That browser holds a proof: a cookie made from the
 * account's stored password hash, which nobody can forge and which stops matching if the password
 * changes. Without it, confirming the email clears the password and every session, and the person, now
 * known to own the email, chooses a new one.
 */

const DAY = 86_400;

function proofOf(secret: string, userId: string, passwordHash: string) {
  return createHmac("sha256", secret).update(`password-proof:${userId}:${passwordHash}`).digest("hex");
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function passwordProof() {
  return {
    id: "password-proof",
    init(ctx) {
      const cookie = cookieName(ctx.baseURL);
      return {
        options: {
          emailVerification: {
            // Runs once the code is checked and before the email counts as confirmed, so there is no
            // moment when the old password works. If it fails, the email stays unconfirmed.
            async beforeEmailVerification(user, request) {
              const row = await ctx.internalAdapter.findUserById(user.id);
              if (!row || row.emailVerified) return;
              const accounts = await ctx.internalAdapter.findAccounts(user.id);
              const hash = accounts.find((a) => a.providerId === "credential")?.password;
              const proof = parseCookies(request?.headers.get("cookie") ?? "").get(cookie);
              if (hash && proof && same(proof, proofOf(ctx.secret, user.id, hash))) return;
              for (const account of accounts) await ctx.internalAdapter.deleteAccount(account.id);
              await ctx.internalAdapter.deleteUserSessions(user.id);
            },
          },
        },
      };
    },
    hooks: {
      after: [
        {
          matcher: (c) => c.path === "/sign-up/email" || c.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as { statusCode?: number; body?: { code?: string } };
            // Signing in: only the "right password, email not confirmed yet" answer needs a proof.
            if (ctx.path === "/sign-in/email" && returned?.body?.code !== "EMAIL_NOT_VERIFIED") return;
            if (ctx.path === "/sign-up/email" && returned?.statusCode && returned.statusCode >= 400) return;
            const { email, password } = ctx.body as { email?: unknown; password?: unknown };
            if (typeof email !== "string" || typeof password !== "string") return;

            const found = await ctx.context.internalAdapter.findUserByEmail(email.toLowerCase(), {
              includeAccounts: true,
            });
            const hash = found?.accounts.find((a) => a.providerId === "credential")?.password;
            // Every sign-up gets a cookie and one password check, real or not, so the answer says
            // nothing about whether the email already has an account.
            let proof = randomBytes(32).toString("hex");
            if (found && hash && !found.user.emailVerified) {
              if (await ctx.context.password.verify({ hash, password }))
                proof = proofOf(ctx.context.secret, found.user.id, hash);
            } else await ctx.context.password.hash(password);
            ctx.setCookie(cookieName(ctx.context.baseURL), proof, {
              httpOnly: true,
              sameSite: "lax",
              path: "/",
              secure: ctx.context.baseURL.startsWith("https://"),
              maxAge: DAY,
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/** __Host- keeps other sites under the same domain from planting one. */
function cookieName(baseURL: string) {
  return baseURL.startsWith("https://") ? "__Host-relay.password-proof" : "relay.password-proof";
}
