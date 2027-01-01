/** When a chat put away can come back, in the phone's own time. */

const at = (now: Date, days: number, hour: number, minute = 0) => {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d;
};

const clock = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The same quick choices as on the website. */
export function snoozeChoices(now = new Date()) {
  const later = new Date(now.getTime() + 3 * 3600_000);
  const tomorrow = at(now, 1, 9);
  const monday = at(now, (8 - now.getDay()) % 7 || 7, 9);
  return [
    { label: "Later today", detail: clock(later), at: later },
    { label: "Tomorrow", detail: clock(tomorrow), at: tomorrow },
    { label: "Next week", detail: `Monday, ${clock(monday)}`, at: monday },
    // At nine in the evening, three hours on is tomorrow already.
  ].filter((c) => c.label !== "Later today" || later.toDateString() === now.toDateString());
}

/** The next two weeks, for choosing a day. */
export const snoozeDays = (now = new Date()) =>
  Array.from({ length: 14 }, (_, i) => {
    const d = at(now, i, 0);
    return {
      date: d,
      label:
        i === 0
          ? "Today"
          : i === 1
            ? "Tomorrow"
            : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }),
    };
  });

/** That day in half hours from six in the morning, without the ones that are over. */
export const snoozeTimes = (day: Date, now = new Date()) =>
  Array.from({ length: 36 }, (_, i) => at(day, 0, 6 + Math.floor(i / 2), (i % 2) * 30))
    .filter((d) => d.getTime() > now.getTime() + 60_000)
    .map((d) => ({ at: d, label: clock(d) }));

/** "3:30 PM", "tomorrow, 9:00 AM" or "Mon 5 Jan, 9:00 AM". */
export function whenLabel(iso: string, now = new Date()) {
  const d = new Date(iso);
  if (d.toDateString() === now.toDateString()) return clock(d);
  if (d.toDateString() === at(now, 1, 0).toDateString()) return `tomorrow, ${clock(d)}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${clock(d)}`;
}
