/** Plain-words numbers for Today and Insights, on the website and the phone. Import from "@relay/core/numbers". */

const whole = new Intl.NumberFormat("en-US");

export const count = (n: number | null | undefined) => whole.format(n ?? 0);

/** "45 s", "12 min", "3 h 20 min", "2 days". */
export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "—";
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h < 24) return rest ? `${h} h ${rest} min` : `${h} h`;
  const d = Math.round(h / 24);
  return `${d} ${d === 1 ? "day" : "days"}`;
}

/** How long ago, for "waiting 12 min". */
export function since(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  return duration(Math.max(0, (now - new Date(iso).getTime()) / 1000));
}

/** "64%" (no decimals), or "—" with nothing to divide by. */
export function percent(part: number, whole: number): string {
  if (!whole) return "—";
  return `${Math.round((part / whole) * 100)}%`;
}

/**
 * The change against the previous period, as a Stat note and trend. `better` says which way is good:
 * more conversations is good, a longer reply time is not.
 */
export function change(
  now: number | null | undefined,
  before: number | null | undefined,
  opts: { better?: "up" | "down"; format?: (n: number) => string; unit?: string } = {},
): { note: string; trend: "up" | "down" | "flat" } | null {
  if (now === null || now === undefined || before === null || before === undefined) return null;
  const better = opts.better ?? "up";
  if (before === 0 && now === 0) return { note: "Same as before", trend: "flat" };
  if (before === 0) return { note: "New this period", trend: better === "up" ? "up" : "down" };
  const diff = now - before;
  if (Math.abs(diff) / Math.abs(before) < 0.01) return { note: "Same as before", trend: "flat" };
  const pct = Math.round((diff / Math.abs(before)) * 100);
  const good = diff > 0 === (better === "up");
  return {
    note: `${diff > 0 ? "+" : ""}${pct}% on the period before`,
    trend: good ? "up" : "down",
  };
}

/** "Mon 3", for chart axes (dates are local YYYY-MM-DD). */
export function shortDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" });
}

/** "3 Nov – 9 Nov 2026". */
export function periodLabel(from: string, to: string): string {
  const f = new Date(`${from}T12:00:00Z`);
  const t = new Date(`${to}T12:00:00Z`);
  const opts = { day: "numeric", month: "short", timeZone: "UTC" } as const;
  if (from === to) return t.toLocaleDateString("en-GB", { ...opts, year: "numeric" });
  return `${f.toLocaleDateString("en-GB", opts)} – ${t.toLocaleDateString("en-GB", { ...opts, year: "numeric" })}`;
}
