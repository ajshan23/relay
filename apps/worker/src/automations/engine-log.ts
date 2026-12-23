import { reportError } from "@relay/errors";
import type { Logger } from "@relay/kairos";

/*
 * What Kairos says while it works. A run that ended in an error means an automation or the AI agent
 * stopped in the middle of somebody's chat: that's reported, with the run's id to open in the Kairos
 * dashboard. Anything it recovers from by itself is only logged.
 */
export const engineLog: Logger = (level, message, data) => {
  if (level === "debug" || level === "info") return;
  if (level === "warn") {
    console.warn(`[kairos] ${message}`, data ?? "");
    return;
  }
  const d = (data ?? {}) as {
    runId?: string;
    tenantId?: string;
    workflow?: string;
    name?: string;
    message?: string;
    code?: string;
    stack?: string;
  };
  const error = Object.assign(new Error(d.message ?? message), d.code ? { code: d.code } : {});
  error.name = d.name ?? "Error";
  // Where it happened, not where it was logged.
  if (d.stack) error.stack = d.stack;
  reportError(error, {
    area: "automations",
    orgId: d.tenantId,
    ids: { runId: d.runId, workflow: d.workflow },
    group: `${message} ${error.name}${d.code ? ` ${d.code}` : ""}`,
  });
};
