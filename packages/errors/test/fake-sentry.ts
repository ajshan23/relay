import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";

export type Received = {
  event_id: string;
  level: string;
  release?: string;
  server_name?: string;
  tags: Record<string, string>;
  user?: Record<string, unknown>;
  contexts: Record<string, Record<string, unknown>>;
  fingerprint?: string[];
  exception: {
    values: { type: string; value: string; stacktrace?: { frames: { context_line?: string }[] } }[];
  };
};

/** Takes reports like Sentry does, and remembers exactly what arrived. */
export async function fakeSentry() {
  const events: Received[] = [];
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const text = (req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
      bodies.push(text);
      const lines = text.split("\n").filter(Boolean);
      for (let i = 1; i < lines.length; i += 2)
        if ((JSON.parse(lines[i] ?? "{}") as { type?: string }).type === "event")
          events.push(JSON.parse(lines[i + 1] ?? "{}") as Received);
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { dsn: `http://public@127.0.0.1:${port}/1`, events, bodies, close: () => server.close() };
}
