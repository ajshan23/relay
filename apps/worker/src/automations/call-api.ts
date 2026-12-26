import { decryptSecretJson } from "@relay/core";
import {
  apiCallLimits,
  apiCallValue,
  apiOrigin,
  buildApiRequest,
  type CallApiConfig,
  type UtilityValue,
  type VariableScope,
} from "@relay/core/automations";
import { HttpCallError, type HttpCallOptions, sendHttpCall } from "@relay/core/http-call";
import { and, type createDb, eq, schema } from "@relay/db";

/*
 * Running a "Call an API" step: the request with this customer's values, the saved key, and what is
 * kept of the answer. A call that only reads is tried again when their system is slow or down. One that
 * may create or change something never is: without an answer nobody knows whether it went through.
 */

type Db = ReturnType<typeof createDb>["db"];

export type ApiCallDeps = HttpCallOptions & {
  secretKey: string;
  /** Milliseconds until this business may call again (0: now). Its limit is per minute. */
  turn?: (organizationId: string) => Promise<number>;
};
export type ApiCallResult = { ok: boolean; value: UtilityValue; ms: number };

/** Extra tries of a call that only reads. */
const READ_AGAIN = 2;

export async function runApiCall(
  db: Db,
  deps: ApiCallDeps,
  o: {
    config: CallApiConfig;
    organizationId: string;
    branchId: string;
    scope: VariableScope;
    /** The same for every try of this step, also after a crash. */
    idempotencyKey: string;
    attempt: number;
  },
): Promise<ApiCallResult> {
  const c = o.config;
  const failed = (error: string, status: number | null = null, ms = 0): ApiCallResult => ({
    ok: false,
    value: apiCallValue(c, { status, error }),
    ms,
  });

  let key: { header: string; value: string } | null = null;
  if (c.keyId) {
    const K = schema.savedApiKey;
    const [row] = await db
      .select()
      .from(K)
      .where(and(eq(K.id, c.keyId), eq(K.organizationId, o.organizationId), eq(K.branchId, o.branchId)))
      .limit(1);
    if (!row) return failed("The saved key was deleted.");
    if (row.origin !== apiOrigin(c.url)) return failed("The saved key belongs to another website.");
    key = {
      header: row.header,
      value: decryptSecretJson<{ value: string }>(row.secret, deps.secretKey).value,
    };
  }

  const reads = c.method === "GET";
  let request: ReturnType<typeof buildApiRequest>;
  try {
    request = buildApiRequest(c, o.scope);
  } catch (err) {
    return failed((err as Error).message);
  }
  // Systems that know this header do the work once, however often the same call arrives.
  if (!reads) request.headers["idempotency-key"] ??= o.idempotencyKey;

  try {
    const res = await sendHttpCall(request, key, deps);
    return { ok: true, value: apiCallValue(c, { status: res.status, data: res.data }), ms: res.ms };
  } catch (err) {
    if (!(err instanceof HttpCallError)) throw err;
    const passing =
      err.failure === "unclear" ||
      (err.httpStatus !== null && [408, 429, 500, 502, 503, 504].includes(err.httpStatus));
    // Thrown, so the step runs again after a pause.
    if (reads && passing && o.attempt <= READ_AGAIN) throw err;
    return failed(err.message, err.httpStatus, err.ms);
  }
}

/** Counts a business's calls in Redis, per minute. Without Redis nobody is held up. */
export function createCallTurns(redis: {
  incr: (key: string) => Promise<number>;
  expire: (key: string, seconds: number) => Promise<number>;
}) {
  return async (organizationId: string): Promise<number> => {
    try {
      const now = Date.now();
      const key = `automations:calls:${organizationId}:${Math.floor(now / 60_000)}`;
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, 120);
      if (n <= apiCallLimits.callsPerMinute) return 0;
      // Spread over the next minute, so they don't all come back at once.
      return 60_000 - (now % 60_000) + Math.floor(Math.random() * 20_000);
    } catch {
      return 0;
    }
  };
}
