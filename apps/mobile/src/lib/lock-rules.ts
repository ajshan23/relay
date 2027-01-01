/** When the app locks itself, as WhatsApp has it. */
export const LOCK_AFTER = [
  { seconds: 0, label: "Right away" },
  { seconds: 60, label: "After 1 minute" },
  { seconds: 15 * 60, label: "After 15 minutes" },
  { seconds: 60 * 60, label: "After 1 hour" },
] as const;

export type LockSetting = { after: number };

/** What was kept on the phone; anything that isn't a choice of ours counts as off. */
export function readLock(kept: string | null): LockSetting | null {
  const after = kept === null || kept === "" ? Number.NaN : Number(kept);
  return LOCK_AFTER.some((x) => x.seconds === after) ? { after } : null;
}

/** Whether it's locked again after being away. A clock that was put back counts as a long time. */
export function locksAfter(setting: LockSetting, leftAt: number, now: number): boolean {
  return now < leftAt || now - leftAt >= setting.after * 1000;
}
