/*
 * Error tracking, the part everything in Relay uses. `reportError` writes the log line and hands the
 * error to whatever collects errors (Sentry, set up once per process by ./node or the web app). This file
 * knows nothing about Sentry and has no dependencies, so any package can use it and the service behind it
 * can change in one place.
 *
 * Report what somebody should look at: a bug, a broken setting, an outage. Not what is part of the day (a
 * wrong phone number, a closed reply window, a job that will be tried again): `console.warn` is for those.
 */

export type ErrorLevel = "fatal" | "error" | "warning";

export type ErrorContext = {
  /** Which part of Relay, "sending" or "broadcasts". Errors are grouped and found by it. */
  area: string;
  level?: ErrorLevel;
  /** The business it happened to. */
  orgId?: string | null;
  userId?: string | null;
  /** Ids that help find it (messageId, broadcastId…). Ids only, never what a customer wrote. */
  ids?: Record<string, string | number | null | undefined>;
  /**
   * Errors with the same name are one problem, however their words differ. Leave it out to group by where
   * in the code it happened.
   */
  group?: string;
};

export type Report = ErrorContext & { error: Error; level: ErrorLevel; reference: string };
export type ErrorSink = (report: Report) => void;

/** Until a process sets one, errors are only logged. */
let sink: ErrorSink = () => {};

/** Set once when the process starts. */
export function setErrorSink(next: ErrorSink) {
  sink = next;
}

/** Whatever was thrown, as an Error. */
export function asError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  const message = (value as { message?: unknown } | null)?.message;
  return new Error(typeof message === "string" ? message : "Something that isn't an Error was thrown");
}

/** Short enough to read out on the phone. */
const newReference = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

/**
 * Logs an error and reports it. Never throws. Returns a reference: it's in the log line and on the report,
 * so what somebody quotes to support leads straight to what happened.
 */
export function reportError(thrown: unknown, context: ErrorContext): string {
  const error = asError(thrown);
  const level = context.level ?? "error";
  const reference = newReference();
  const about = Object.entries({ org: context.orgId, ...context.ids })
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");
  console[level === "warning" ? "warn" : "error"](
    `[${context.area}] ref=${reference}${about ? ` ${about}` : ""}`,
    error,
  );
  try {
    sink({ ...context, error, level, reference });
  } catch (err) {
    console.warn("[errors] not reported", (err as Error).message);
  }
  return reference;
}

/** Reports something wrong that nothing threw: messages stuck in a queue, a count that doesn't add up. */
export function reportProblem(message: string, context: ErrorContext): string {
  const error = new Error(message);
  error.name = "Problem";
  return reportError(error, { group: context.area, ...context });
}
