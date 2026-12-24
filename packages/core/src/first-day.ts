import { localTime, nextDate } from "./bookings";
import type { StartStep } from "./learn";

/*
 * What follows a business's first day: when its two emails go out, and how far each business got (for
 * Relay's own admin page). Only rules here; the worker sends (apps/worker/src/agent/first-day-emails.ts).
 */

/** morning: what the agent did on the first day she answered customers. reminder: they stopped halfway. */
export type FirstDayEmail = "morning" | "reminder";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The morning email goes between these hours, where the business is. */
const MORNING = { from: 8 * 60, to: 14 * 60 };
/** The reminder goes in the working day, and never within a day of the last thing they did. */
const REMINDER = { from: 10 * 60, to: 17 * 60, quietMs: 20 * HOUR, lateMs: 4 * DAY, newMs: 14 * DAY };

/** How far back a sweep has to look for each. */
export const firstDayWindows = { morningMs: 2 * DAY, reminderMs: REMINDER.newMs };

/** Whether now is the morning after the day the agent answered her first customer. */
export function morningDue(firstCustomerAt: Date, timezone: string, now: Date): boolean {
  const { date, minute } = localTime(now, timezone);
  return (
    date === nextDate(localTime(firstCustomerAt, timezone).date) &&
    minute >= MORNING.from &&
    minute < MORNING.to
  );
}

/** Whether a business that stopped setting up is due its one reminder. */
export function reminderDue(at: { joined: Date; last: Date; now: Date }, timezone: string): boolean {
  const quiet = at.now.getTime() - at.last.getTime();
  const { minute } = localTime(at.now, timezone);
  return (
    quiet >= REMINDER.quietMs &&
    quiet <= REMINDER.lateMs &&
    at.now.getTime() - at.joined.getTime() <= REMINDER.newMs &&
    minute >= REMINDER.from &&
    minute < REMINDER.to
  );
}

/** What someone who stopped halfway would do next. */
export type SetupStage = "learn" | "connect" | "test" | "choose";

/** The next thing to do, or null when there's nothing to remind them of. */
export function setupStage(s: {
  steps: Partial<Record<StartStep, unknown>>;
  whatsapp: boolean;
  /** Every agent of the business. */
  agents: ("draft" | "testing" | "live" | "paused")[];
}): SetupStage | null {
  if (s.agents.includes("live")) return s.whatsapp ? null : "connect";
  // Paused is a choice somebody made.
  if (s.agents.includes("paused")) return null;
  // Using the inbox without an agent is a way to use Relay, not a stop.
  if (!s.steps.learned && !s.steps.tried) return s.whatsapp ? null : "learn";
  if (!s.whatsapp) return "connect";
  return s.agents.includes("testing") ? "choose" : "test";
}

/** Addresses that belong to nobody (reserved for tests and examples): sending to them only bounces. */
export const nobodysAddress = (email: string) =>
  /(\.|@)(test|example|invalid|localhost)$|@example\.(com|net|org)$/i.test(email.trim());

/* ------------------------------------------------------------------ how far businesses get */

/** Steps are noted since this day; a business that joined before it would look stuck. */
export const firstDaysSince = "2026-12-23";

/** The main path, in order. The other steps (taught, shared, tested…) are extras along the way. */
export const mainPath = [
  { step: "joined", label: "Signed up" },
  { step: "learned", label: "Mira learned the business" },
  { step: "tried", label: "Tried her in the test chat" },
  { step: "whatsapp_connected", label: "Connected WhatsApp" },
  { step: "live", label: "Let her answer customers" },
  { step: "first_customer", label: "First customer answered" },
] as const satisfies { step: StartStep | "joined"; label: string }[];

export type BusinessFirstDay = {
  joinedAt: string;
  steps: Partial<Record<StartStep, string>>;
};

export type PathRow = {
  step: StartStep | "joined";
  label: string;
  reached: number;
  /** The typical (median) time from signing up, or null when nobody got here. */
  typicalMs: number | null;
};

export function howFar(businesses: BusinessFirstDay[]): PathRow[] {
  return mainPath.map(({ step, label }) => {
    const times = businesses
      .flatMap((b) => {
        const at = step === "joined" ? b.joinedAt : b.steps[step];
        return at ? [Math.max(0, Date.parse(at) - Date.parse(b.joinedAt))] : [];
      })
      .sort((a, b) => a - b);
    const mid = times.length / 2;
    const typicalMs = !times.length
      ? null
      : times.length % 2
        ? (times[Math.floor(mid)] ?? 0)
        : ((times[mid - 1] ?? 0) + (times[mid] ?? 0)) / 2;
    return { step, label, reached: times.length, typicalMs };
  });
}

/** The furthest main step a business has reached. */
export function furthest(b: BusinessFirstDay): (typeof mainPath)[number] {
  return [...mainPath].reverse().find((s) => s.step !== "joined" && b.steps[s.step]) ?? mainPath[0];
}
