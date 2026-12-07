import { newId } from "@relay/core";
import { readUnsubscribeToken } from "@relay/core/unsubscribe";
import { and, eq, schema } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../../context";

/*
 * Unsubscribe links from email broadcasts (public; the web app forwards /u/* here).
 *   GET  /u/<token>  a page with one button. Opening the link alone changes nothing: mail scanners open
 *                    every link in an email.
 *   POST /u/<token>  unsubscribes. Gmail and Outlook post here themselves for their own Unsubscribe
 *                    button (List-Unsubscribe-Post: One-Click), and the page's button posts here too.
 * Unsubscribing stops broadcasts from that email inbox; the person can still write to the business.
 */

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#1f2328;background:#fafafa}main{max-width:26rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#57606a;line-height:1.5;margin:0 0 1.25rem}button{font:inherit;font-weight:600;color:#fff;background:#1f2328;border:0;border-radius:.5rem;padding:.65rem 1.25rem;cursor:pointer}</style></head><body><main>${body}</main></body></html>`;
}

const broken = page(
  "Link not found",
  "<h1>This link doesn't work</h1><p>It may have been copied only in part. Use the link in the email again.</p>",
);

export function unsubscribeRoutes(ctx: AppContext) {
  const app = new Hono();
  const secret = ctx.config.BETTER_AUTH_SECRET;

  /** The contact and inbox the token names, if both still exist. */
  async function target(token: string) {
    const t = readUnsubscribeToken(secret, token);
    if (!t) return null;
    const [row] = await ctx.db
      .select({
        contactId: schema.contact.id,
        organizationId: schema.contact.organizationId,
        email: schema.contact.email,
        channelAccountId: schema.channelAccount.id,
        sender: schema.channelAccount.displayName,
      })
      .from(schema.contact)
      .innerJoin(
        schema.channelAccount,
        and(
          eq(schema.channelAccount.id, t.channelAccountId),
          eq(schema.channelAccount.organizationId, schema.contact.organizationId),
        ),
      )
      .where(eq(schema.contact.id, t.contactId))
      .limit(1);
    return row ?? null;
  }

  app.get("/:token", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const t = await target(c.req.param("token"));
    if (!t) return c.html(broken, 404);
    const who = t.email ? ` (${escapeHtml(t.email)})` : "";
    return c.html(
      page(
        "Unsubscribe",
        `<h1>Unsubscribe from ${escapeHtml(t.sender)}?</h1><p>You${who} won't get their marketing emails any more. You can still write to them, and they can still reply.</p><form method="post"><button type="submit">Unsubscribe</button></form>`,
      ),
    );
  });

  app.post("/:token", async (c) => {
    c.header("Cache-Control", "no-store");
    const t = await target(c.req.param("token"));
    if (!t) return c.html(broken, 404);
    await ctx.db
      .insert(schema.contactOptOut)
      .values({
        id: newId("contactOptOut"),
        organizationId: t.organizationId,
        contactId: t.contactId,
        channelAccountId: t.channelAccountId,
        source: "unsubscribed",
      })
      .onConflictDoNothing();
    return c.html(
      page(
        "Unsubscribed",
        `<h1>You're unsubscribed</h1><p>${escapeHtml(t.sender)} won't send you marketing emails any more.</p>`,
      ),
    );
  });

  return app;
}
