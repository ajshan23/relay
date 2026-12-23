import { reportError } from "@relay/errors";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";

/**
 * The answer to a request that failed in a way nobody planned for: reported with who and where (the
 * route's pattern, not the address, which can hold a search), and answered with a reference the person can
 * quote to support.
 */
export function internalError(err: Error, c: Context, area: string) {
  // Hono's own refusals (a body over the limit) are answers, not errors.
  if (err instanceof HTTPException && err.status < 500) return err.getResponse();
  const who = c.var as { access?: { orgId?: string; userId?: string }; user?: { id?: string } };
  const reference = reportError(err, {
    area,
    orgId: who.access?.orgId,
    userId: who.access?.userId ?? who.user?.id,
    ids: { route: `${c.req.method} ${routePath(c, -1)}` },
  });
  return c.json({ error: "internal_error", reference }, 500);
}
