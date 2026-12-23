/*
 * Keeps a flood of errors from becoming a flood of reports. When the database is away every message fails
 * the same way, thousands of times a minute: the first few say it all, and the rest would use up a month's
 * quota in an hour and hide everything else. Each problem gets a few reports a minute, the next one says
 * how many were left out, and all of them together have a limit too.
 */

const MINUTE = 60_000;

export type Limits = { perProblem?: number; perMinute?: number; now?: () => number };

export function createLimit({ perProblem = 5, perMinute = 60, now = Date.now }: Limits = {}) {
  type Seen = { from: number; sent: number; leftOut: number };
  const problems = new Map<string, Seen>();
  let all: Seen = { from: 0, sent: 0, leftOut: 0 };

  return {
    /** Whether to send this one; `leftOut` is how many like it weren't sent since the last that was. */
    take(problem: string): { send: boolean; leftOut: number } {
      const at = now();
      if (at - all.from >= MINUTE) {
        all = { from: at, sent: 0, leftOut: 0 };
        // Problems that went quiet are forgotten, so this never grows for ever.
        for (const [key, p] of problems) if (at - p.from >= 10 * MINUTE) problems.delete(key);
      }
      let mine = problems.get(problem);
      if (!mine) {
        mine = { from: at, sent: 0, leftOut: 0 };
        problems.set(problem, mine);
      } else if (at - mine.from >= MINUTE) {
        mine.from = at;
        mine.sent = 0;
      }
      if (mine.sent >= perProblem || all.sent >= perMinute) {
        mine.leftOut++;
        return { send: false, leftOut: mine.leftOut };
      }
      mine.sent++;
      all.sent++;
      const { leftOut } = mine;
      mine.leftOut = 0;
      return { send: true, leftOut };
    },
    size: () => problems.size,
  };
}
