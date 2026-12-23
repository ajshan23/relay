import { execFileSync } from "node:child_process";
import {
  captureException,
  contextLinesIntegration,
  type ExhaustiveDataCollection,
  eventFiltersIntegration,
  flush,
  functionToStringIntegration,
  getClient,
  initWithoutDefaultIntegrations,
  linkedErrorsIntegration,
  nodeContextIntegration,
  onUncaughtExceptionIntegration,
  onUnhandledRejectionIntegration,
} from "@sentry/node";
import { cleanEvent, type SentEvent } from "./event";
import { type Report, reportProblem, setErrorSink } from "./index";
import { createLimit, type Limits } from "./limit";
import { rootCause } from "./privacy";

/*
 * Error tracking for a server process: the API, live updates, the worker. Errors only (no traces, logs or
 * recordings), and nothing is collected by itself: a report is what reportError was given, cleaned.
 *
 * Settings, all optional; without SENTRY_DSN errors are only logged:
 *   SENTRY_DSN           where reports go (a Sentry project, or any service that speaks its protocol)
 *   SENTRY_ENVIRONMENT   "production" by default on a server
 *   RELAY_RELEASE        the version running; the git commit by default
 */

/** Every kind of data the SDK could collect, switched off. A new kind in an update fails the build here. */
const collectNothing = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  // Lines of our own code around the one that failed.
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/** The commit running, so an error says which deploy brought it. */
export function runningRelease(): string | undefined {
  if (process.env.RELAY_RELEASE) return process.env.RELAY_RELEASE;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .slice(0, 12);
  } catch {
    return undefined;
  }
}

/** Which problem this is, for the limit: the area and where it happened, not the words. */
function problemOf({ area, group, error }: Report): string {
  if (group) return `${area}:${group}`;
  const cause = rootCause(error) as Error & { code?: unknown };
  const where = error.stack?.split("\n").find((l) => l.includes(" at ") && !l.includes("node_modules")) ?? "";
  return `${area}:${cause.name}:${String(cause.code ?? "")}:${where.trim()}`;
}

/**
 * Starts error tracking for this process. Import a file that calls it before anything else, so an error
 * while the rest is loading is reported too.
 */
export function startErrors({
  service,
  dsn = process.env.SENTRY_DSN,
  limits,
  crashes = true,
}: {
  /** "api", "realtime", "worker" or "web". */
  service: string;
  dsn?: string;
  limits?: Limits;
  /**
   * Report what nobody caught, and end the process as Node would. Off inside Next.js, which looks after
   * its own process and hands us its errors (instrumentation.ts).
   */
  crashes?: boolean;
}): boolean {
  if (!dsn) return false;
  const limit = createLimit(limits);

  initWithoutDefaultIntegrations({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "development",
    release: runningRelease(),
    serverName: service,
    initialScope: { tags: { service } },
    dataCollection: collectNothing,
    maxBreadcrumbs: 0,
    sendClientReports: false,
    enableOpenTelemetrySetup: false,
    enableRuntimeChannelInjection: false,
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      linkedErrorsIntegration(),
      contextLinesIntegration(),
      nodeContextIntegration({
        app: true,
        os: true,
        device: { cpu: true, memory: true },
        culture: false,
        cloudResource: false,
      }),
      // Both still end the process, as Node does by itself, once the report is out: pm2 starts it fresh.
      ...(crashes
        ? [onUncaughtExceptionIntegration(), onUnhandledRejectionIntegration({ mode: "strict" })]
        : []),
    ],
    beforeSend: (event) => cleanEvent(event as SentEvent) as typeof event,
  });

  setErrorSink((report) => {
    const { error, area, level, orgId, userId, ids, group, reference } = report;
    const { send, leftOut } = limit.take(problemOf(report));
    if (!send) return;
    const known = Object.entries(ids ?? {}).filter(([, v]) => v !== null && v !== undefined);
    captureException(error, {
      captureContext: {
        level,
        user: userId ? { id: userId } : undefined,
        tags: { area, reference, ...(orgId ? { org: orgId } : {}) },
        contexts: {
          ...(known.length ? { ids: Object.fromEntries(known) } : {}),
          ...(leftOut
            ? { left_out: { count: leftOut, why: "The same problem, too often to send each one" } }
            : {}),
        },
        fingerprint: group ? [area, group] : ["{{ default }}", area],
      },
    });
  });
  return true;
}

/** Sends what's still on its way. Call it before the process ends. */
export async function flushErrors(timeoutMs = 2_000) {
  if (getClient()) await flush(timeoutMs).catch(() => false);
}

export { reportProblem };
