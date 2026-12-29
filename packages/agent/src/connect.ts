import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  agentToolLimits,
  type HttpToolConfig,
  type McpServerTool,
  pickAnswer,
  type ToolSecret,
} from "@relay/core/agent-tools";
import {
  HttpCallError,
  type HttpCallOptions,
  httpCallLimits,
  parseAnswer,
  sendHttpCall,
} from "@relay/core/http-call";
import { fillJson, insideJsonString } from "@relay/core/json-template";
import { assertPublicUrl, publicFetch } from "@relay/core/net";
import type { CustomToolDef, CustomToolRunner } from "./custom";
import type { RunContext } from "./types";

/*
 * Calling a business's own system: one API call filled in from a template, or a tool on an MCP
 * server. Only public addresses, a time limit and a size cap; failures come back as errors in plain
 * words the agent can pass on ("Their system answered 404: order not found").
 */

export type ConnectOptions = HttpCallOptions;

/** A failed call, with what the log shows. */
export { HttpCallError as ToolCallError };

const fetchFor = (opts: ConnectOptions) => opts.fetch ?? publicFetch(opts);

// ------------------------------------------------------------------ templates

/** The values a template may use: the agent's inputs and what the chat knows. */
export function templateValues(input: Record<string, unknown>, ctx: RunContext): Record<string, unknown> {
  const values: Record<string, unknown> = {
    "contact.phone": ctx.contact?.phone ?? "",
    "contact.name": ctx.contact?.name ?? "",
    "chat.id": ctx.conversationId ?? "",
  };
  for (const [k, v] of Object.entries(ctx.contact?.fields ?? {})) values[`contact.fields.${k}`] = v;
  for (const [k, v] of Object.entries(input)) values[`input.${k}`] = v;
  return values;
}

const token = /\{\{\s*([^}]+?)\s*\}\}/g;

/**
 * Fills {{…}} in a URL (values URL-encoded), a header (line breaks removed) or a JSON body: inside a
 * string a value is escaped, a bare {{…}} becomes a JSON value (number, true/false, null when missing).
 */
export function fillTemplate(
  text: string,
  values: Record<string, unknown>,
  mode: "url" | "text" | "json",
): string {
  if (mode !== "json")
    return text.replace(token, (_m, key: string) => {
      const v = values[key];
      const s = v == null ? "" : String(v);
      return mode === "url" ? encodeURIComponent(s) : s.replace(/[\r\n]+/g, " ");
    });
  return fillJson(text, token, (m, inString) => {
    const v = values[m[1] as string];
    return inString ? insideJsonString(v) : JSON.stringify(v ?? null);
  });
}

/** The request an API call would send, with nothing sent (for Try, the log and the Test button). */
export function buildHttpRequest(
  config: HttpToolConfig,
  secret: ToolSecret | null,
  input: Record<string, unknown>,
  ctx: RunContext,
): { method: string; url: string; headers: Record<string, string>; body: unknown } {
  const values = templateValues(input, ctx);
  const url = new URL(fillTemplate(config.url, values, "url"));
  for (const q of config.query) {
    const v = fillTemplate(q.value, values, "text");
    if (v !== "") url.searchParams.append(q.key, v);
  }
  const headers: Record<string, string> = { accept: "application/json, text/plain;q=0.9" };
  for (const h of config.headers) headers[h.key] = fillTemplate(h.value, values, "text");
  let body: unknown;
  if (config.method !== "GET" && config.body.trim()) {
    const filled = fillTemplate(config.body, values, "json");
    try {
      body = JSON.parse(filled);
    } catch {
      throw new HttpCallError("The tool's body isn't valid JSON once the values are filled in.", null, 0);
    }
    headers["content-type"] = "application/json";
  }
  if (secret) headers[secret.header] = secret.value;
  return { method: config.method, url: url.toString(), headers, body };
}

/** One API call. Returns the answer (only the ticked parts when `pick` is set). */
export async function callHttpTool(
  config: HttpToolConfig,
  secret: ToolSecret | null,
  input: Record<string, unknown>,
  ctx: RunContext,
  opts: ConnectOptions = {},
): Promise<{ status: number; ms: number; data: unknown; raw: unknown }> {
  // The key goes separately, so it's dropped if their system sends us to another website.
  const { body, ...req } = buildHttpRequest(config, null, input, ctx);
  const res = await sendHttpCall(
    { ...req, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
    secret,
    opts,
  );
  return { status: res.status, ms: res.ms, data: pickAnswer(res.data, config.pick) ?? null, raw: res.data };
}

// ------------------------------------------------------------------ MCP

/**
 * fetch for an MCP server. It may move us to another path on its own website (or from http to https),
 * but not to another one: the key, often in a header of its own that fetch doesn't drop, would go along.
 */
function sameSiteFetch(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    let url = new URL(input instanceof Request ? input.url : String(input));
    for (let hop = 0; ; hop++) {
      const res = await send(url, { ...init, redirect: "manual" });
      const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (!to) return res;
      await res.body?.cancel().catch(() => {});
      const next = new URL(to, url);
      const nowHttps =
        url.protocol === "http:" && next.protocol === "https:" && next.hostname === url.hostname;
      if (next.origin !== url.origin && !nowHttps)
        throw new Error(`it sent us to another website, ${next.host}: use that address instead`);
      if (hop >= httpCallLimits.redirects) throw new Error("it keeps sending us to another address");
      url = next;
    }
  };
}

async function withMcp<T>(
  url: string,
  secret: ToolSecret | null,
  opts: ConnectOptions,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  await assertPublicUrl(url, opts);
  const client = new Client({ name: "relay", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: sameSiteFetch(fetchFor(opts)),
    requestInit: { headers: secret ? { [secret.header]: secret.value } : {} },
  });
  const timeout = opts.timeoutMs ?? agentToolLimits.timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport, { timeout });
        return fn(client);
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The MCP server took too long to answer.")), timeout * 2);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => {});
  }
}

/** The tools an MCP server offers (allowed and confirm are the defaults; the business picks). */
export async function listMcpTools(
  url: string,
  secret: ToolSecret | null,
  opts: ConnectOptions = {},
): Promise<McpServerTool[]> {
  return withMcp(url, secret, opts, async (client) => {
    const out: McpServerTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      for (const t of page.tools) {
        const readOnly = t.annotations?.readOnlyHint === true;
        out.push({
          name: t.name,
          description: (t.description ?? t.annotations?.title ?? "").slice(0, 4000),
          inputSchema: t.inputSchema as Record<string, unknown>,
          readOnly,
          allowed: false,
          confirm: !readOnly,
        });
      }
      cursor = page.nextCursor;
    } while (cursor && out.length < 200);
    return out;
  });
}

/** Calls one MCP tool. Its text answers are read as JSON when they are JSON. */
export async function callMcpTool(
  url: string,
  secret: ToolSecret | null,
  name: string,
  args: Record<string, unknown>,
  opts: ConnectOptions = {},
): Promise<{ ms: number; data: unknown }> {
  const started = Date.now();
  let result: Awaited<ReturnType<Client["callTool"]>>;
  try {
    result = await withMcp(url, secret, opts, (client) =>
      client.callTool({ name, arguments: args }, undefined, {
        timeout: opts.timeoutMs ?? agentToolLimits.timeoutMs,
      }),
    );
  } catch (err) {
    throw new HttpCallError(
      `Couldn't use the MCP server (${err instanceof Error ? err.message : String(err)}).`,
      null,
      Date.now() - started,
    );
  }
  const ms = Date.now() - started;
  const texts = Array.isArray(result.content)
    ? (result.content as { type: string; text?: string }[])
        .filter((c) => c.type === "text" && c.text)
        .map((c) => parseAnswer(c.text as string))
    : [];
  if (result.isError)
    throw new HttpCallError(`The tool failed: ${JSON.stringify(texts).slice(0, 300)}`, null, ms);
  const data = result.structuredContent ?? (texts.length === 1 ? texts[0] : texts);
  return { ms, data };
}

// ------------------------------------------------------------------ one runner for both

export type ToolCallLog = {
  def: CustomToolDef;
  mcpTool: string | null;
  ok: boolean;
  httpStatus: number | null;
  ms: number;
  error: string | null;
  ctx: RunContext;
};

/** Runs any business tool and tells `onCall` how it went (for the Recent calls list). */
export function createToolRunner(
  opts: ConnectOptions & { onCall?: (log: ToolCallLog) => Promise<void> | void } = {},
): CustomToolRunner {
  return async (def, mcpTool, input, ctx) => {
    const log = (l: Omit<ToolCallLog, "def" | "mcpTool" | "ctx">) =>
      Promise.resolve(opts.onCall?.({ def, mcpTool, ctx, ...l })).catch(() => {});
    try {
      if (def.kind === "http") {
        const res = await callHttpTool(def.config, def.secret, input, ctx, opts);
        await log({ ok: true, httpStatus: res.status, ms: res.ms, error: null });
        return res.data;
      }
      const res = await callMcpTool(def.config.url, def.secret, mcpTool ?? "", input, opts);
      await log({ ok: true, httpStatus: null, ms: res.ms, error: null });
      return res.data;
    } catch (err) {
      const e =
        err instanceof HttpCallError
          ? err
          : new HttpCallError(String((err as Error)?.message ?? err), null, 0);
      await log({ ok: false, httpStatus: e.httpStatus, ms: e.ms, error: e.message });
      throw e;
    }
  };
}
