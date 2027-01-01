import { allPermissions, can, companyPermissions } from "@relay/core/permissions";
import { eq, planOf, schema } from "@relay/db";
import { APIError } from "better-auth/api";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { isPlatformAdmin } from "../admin/routes";
import { auth } from "../auth/auth";
import { type AuthEnv, requireSession } from "../auth/session";
import { loadAccess } from "../branches/access";
import { listBranches } from "../branches/queries";

/**
 * GET /api/me: the signed-in user, their active company, what they may do across the company, and
 * the branches they can reach with what they may do in each (see @relay/core/permissions).
 */
export function meRoutes(ctx: AppContext) {
  const app = new Hono<AuthEnv>();
  app.use(requireSession);

  app.get("/", async (c) => {
    const { id, name, email, image } = c.var.user;
    const user = { id, name, email, image: image ?? null };
    const platformAdmin = isPlatformAdmin(ctx, email);
    const access = await loadAccess(ctx, id, c.var.session.activeOrganizationId);
    if (!access)
      return c.json({
        user,
        organization: null,
        orgRole: null,
        owner: false,
        permissions: [],
        branches: [],
        platformAdmin,
      });

    const [org] = await ctx.db
      .select({ id: schema.organization.id, name: schema.organization.name, slug: schema.organization.slug })
      .from(schema.organization)
      .where(eq(schema.organization.id, access.orgId));
    const branches = (await listBranches(ctx, access)).map(
      ({ id, name, slug, timezone, logoUrl, place, role, permissions }) => ({
        id,
        name,
        slug,
        timezone,
        logoUrl,
        place,
        role,
        permissions,
      }),
    );
    // Company-wide permissions (numbers, team, roles, settings...).
    const permissions = allPermissions.filter((p) => companyPermissions.has(p) && can(access, p));
    return c.json({
      user,
      organization: org ?? null,
      // Kept for older screens: "owner", "admin" (can change anyone's access) or "member".
      orgRole: access.owner ? "owner" : can(access, "team.edit_access") ? "admin" : "member",
      owner: access.owner,
      permissions,
      branches,
      // The business's plan: what it includes and whether it's running (see @relay/core plans.ts).
      plan: await planOf(ctx.db, access.orgId),
      platformAdmin,
    });
  });

  /**
   * POST /api/me/password: the first password, for someone who confirmed their email on an account
   * whose earlier password was cleared (see auth/password-proof.ts). Never changes an existing one, and
   * refuses accounts that sign in another way.
   */
  app.post("/password", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { password?: unknown } | null;
    if (typeof body?.password !== "string")
      return c.json({ error: "invalid", message: "Choose a password." }, 422);
    const headers = c.req.raw.headers;
    if ((await auth.api.listUserAccounts({ headers })).length)
      return c.json({ error: "already_set", message: "This account already has a way to sign in." }, 409);
    try {
      await auth.api.setPassword({ body: { newPassword: body.password }, headers });
    } catch (err) {
      if (err instanceof APIError)
        return c.json({ error: "invalid", message: "Use 10 to 128 characters." }, 422);
      throw err;
    }
    return c.json({ ok: true });
  });

  return app;
}
