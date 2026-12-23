/*
 * Passes the browser's error reports on to where they belong, from an address of our own. Anybody can call
 * it, so it only takes what looks like a report for our project, no bigger than one is, and not too many.
 * Nothing about the request goes along: no cookies, no address of the sender.
 */

const MAX_BYTES = 200_000;
const PER_MINUTE = 300;

export function createTunnel({ dsn, send = fetch }: { dsn: string | undefined; send?: typeof fetch }) {
  const target = dsn ? new URL(dsn) : null;
  const project = target?.pathname.replace(/^\//, "");
  let minute = 0;
  let count = 0;

  return async (request: Request): Promise<Response> => {
    const answer = (status: number) => new Response(null, { status });
    if (!target || !project) return answer(404);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return answer(413);
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) {
      minute = now;
      count = 0;
    }
    if (++count > PER_MINUTE) return answer(429);

    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > MAX_BYTES) return answer(413);
    try {
      // The first line says which project it's for.
      const end = body.indexOf(10);
      const head = JSON.parse(new TextDecoder().decode(body.subarray(0, end < 0 ? undefined : end))) as {
        dsn?: string;
      };
      const meant = new URL(head.dsn ?? "");
      if (meant.host !== target.host || meant.pathname !== target.pathname) return answer(403);
    } catch {
      return answer(400);
    }
    const res = await send(`${target.protocol}//${target.host}/api/${project}/envelope/`, {
      method: "POST",
      body,
      headers: { "content-type": "application/x-sentry-envelope" },
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    return answer(res ? res.status : 502);
  };
}
