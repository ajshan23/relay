import { publicFetch } from "@relay/core/net";
import { isMapHost, type MapLink, readMapLink } from "@relay/core/places";
import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * POST /api/places/read { link }: what a map link points at, for setting a branch's place. Short links are
 * followed, from one map address to the next only; no page is read.
 */

const HOPS = 5;

export async function resolveMapLink(link: string, fetcher: typeof fetch): Promise<MapLink | null> {
  let read = readMapLink(link);
  let next = link.match(/https?:\/\/\S+/i)?.[0];
  for (let i = 0; read && !read.point && next && i < HOPS; i++) {
    const res = await fetcher(next, { redirect: "manual", signal: AbortSignal.timeout(6_000) });
    await res.body?.cancel();
    const to = res.headers.get("location");
    if (!to) break;
    const url = new URL(to, next);
    if (!/^https?:$/.test(url.protocol) || !isMapHost(url.hostname)) break;
    next = url.href;
    const further = readMapLink(next);
    read = { point: further?.point ?? null, name: further?.name ?? read.name };
  }
  return read;
}

export function placeRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));
  app.post("/read", async (c) => {
    const parsed = await parseBody(c, z.object({ link: z.string().trim().min(1).max(3000) }));
    if ("error" in parsed) return parsed.error;
    const found = await resolveMapLink(parsed.data.link, publicFetch()).catch(() => null);
    if (!found)
      return fail(
        c,
        422,
        "not_a_map_link",
        "That isn't a link from Google Maps or Apple Maps, or it can't be opened.",
      );
    return c.json(found);
  });
  return app;
}
