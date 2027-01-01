import type { PlannedMessage } from "@relay/core/inbox-types";
import { snoozeChoices, snoozeDays, snoozeTimes, whenLabel } from "./snooze";

/** When a message can go out later, in the phone's own time. `until`: the end of WhatsApp's 24 hours, or null. */

/** A minute to spare, so it isn't refused for being a moment too late. */
const fits = (at: Date, until: Date | null) => !until || at.getTime() < until.getTime() - 60_000;

/** The quick choices that are still in time. */
export function laterChoices(until: Date | null, now = new Date()) {
  const hour = new Date(now.getTime() + 3600_000);
  return [
    { label: "In an hour", detail: whenLabel(hour.toISOString(), now), at: hour },
    ...snoozeChoices(now),
  ].filter((c) => fits(c.at, until));
}

/** Days with a time left in them, each with its half hours. */
export const laterDays = (until: Date | null, now = new Date()) =>
  snoozeDays(now)
    .map((d) => ({ ...d, times: snoozeTimes(d.date, now).filter((t) => fits(t.at, until)) }))
    .filter((d) => d.times.length > 0);

/** The line over the reply box: what comes next, or what didn't go. */
export function plannedLine(planned: PlannedMessage[], now = new Date()) {
  const failed = planned.filter((p) => p.status === "failed").length;
  if (failed)
    return { failed: true, text: failed === 1 ? "1 message didn't go" : `${failed} messages didn't go` };
  const next = planned[0];
  if (!next) return null;
  const when = whenLabel(next.sendAt, now);
  return {
    failed: false,
    text: planned.length === 1 ? `Goes out ${when}` : `${planned.length} planned, next ${when}`,
  };
}
