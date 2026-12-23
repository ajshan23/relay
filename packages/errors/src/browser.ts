import {
  BrowserClient,
  breadcrumbsIntegration,
  dedupeIntegration,
  defaultStackParser,
  type ExhaustiveDataCollection,
  eventFiltersIntegration,
  functionToStringIntegration,
  getCurrentScope,
  globalHandlersIntegration,
  httpContextIntegration,
  linkedErrorsIntegration,
  makeFetchTransport,
} from "@sentry/browser";
import { cleanEvent, type SentEvent } from "./event";
import { setErrorSink } from "./index";
import { createLimit } from "./limit";
import { rootCause } from "./privacy";

/*
 * Error tracking in the browser: errors nobody caught, and the ones the app reports (its error screens).
 * No recordings, no clicks, no traces, and nothing of what's on screen; the last few pages and requests go
 * along as addresses without their search part. Only the pieces used here are bundled.
 */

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
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/** What browsers say about things that aren't our bugs, or that the server reports with more detail. */
const notOurs = [
  // Harmless, and every browser words it differently.
  /ResizeObserver loop/,
  // Left the page, or the connection dropped.
  /AbortError/,
  /^(TypeError: )?(Failed to fetch|NetworkError when attempting|Load failed|cancelled)/,
];

export function startBrowserErrors({
  dsn,
  tunnel,
  release,
  environment,
}: {
  dsn: string;
  /** A path on our own address that passes reports on: ad blockers stop the ones sent straight to Sentry. */
  tunnel: string;
  release?: string;
  environment?: string;
}) {
  const limit = createLimit({ perProblem: 3, perMinute: 20 });
  const client = new BrowserClient({
    dsn,
    tunnel,
    release,
    environment,
    transport: makeFetchTransport,
    transportOptions: { fetchOptions: { credentials: "omit" } },
    stackParser: defaultStackParser,
    dataCollection: collectNothing,
    maxBreadcrumbs: 20,
    sendClientReports: false,
    ignoreErrors: notOurs,
    // Only code of ours: browser extensions fail on our pages too.
    allowUrls: [window.location.origin],
    integrations: [
      eventFiltersIntegration(),
      functionToStringIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
      globalHandlersIntegration(),
      breadcrumbsIntegration({ dom: false, xhr: false, fetch: true, history: true }),
    ],
    // Pages and the API. Next.js also loads pages ahead of time, which says nothing about the person.
    beforeBreadcrumb: (b) => (b.category === "fetch" && !String(b.data?.url).includes("/api/") ? null : b),
    beforeSend(event) {
      const first = event.exception?.values?.at(-1);
      const problem = `${String(event.tags?.area ?? "page")}:${first?.type}:${first?.value}`;
      const { send, leftOut } = limit.take(problem);
      if (!send) return null;
      if (leftOut) event.contexts = { ...event.contexts, left_out: { count: leftOut } };
      // Which browser, to tell a bug in one from a bug in all. The only header sent.
      event.request = { ...event.request, headers: { "User-Agent": navigator.userAgent } };
      return cleanEvent(event as SentEvent) as typeof event;
    },
  });
  const scope = getCurrentScope();
  scope.setClient(client);
  scope.setTag("service", "browser");
  client.init();

  setErrorSink(({ error, area, level, orgId, ids, group, reference }) => {
    const known = Object.entries(ids ?? {}).filter(([, v]) => v !== null && v !== undefined);
    scope.captureException(error, {
      captureContext: {
        level,
        tags: { area, reference, ...(orgId ? { org: orgId } : {}) },
        contexts: known.length ? { ids: Object.fromEntries(known) } : {},
        fingerprint: group ? [area, group] : ["{{ default }}", rootCause(error).name],
      },
    });
  });
}

/** Whose browser it is, by id only. Null after signing out. */
export function setErrorPerson(person: { userId: string; orgId: string | null } | null) {
  const scope = getCurrentScope();
  scope.setUser(person ? { id: person.userId } : null);
  scope.setTag("org", person?.orgId ?? undefined);
}
