/*
 * Doing small database work together. One question about 100 rows costs about the same as one about a
 * single row, so under load each statement carries many jobs' work, while a quiet moment waits for nobody.
 */

type Waiting<T, R> = { item: T; resolve: (result: R) => void; reject: (err: unknown) => void };

/**
 * Collects items and hands them to `run` in groups. No timer: the first item goes at once, and whatever
 * arrives while a group is running goes in the next. `run` returns one result per item, in order. When a
 * group fails, its items are tried one by one, so a bad one fails alone; with `alone: false` they all
 * fail, for work that must not be asked for twice.
 */
export function createBatcher<T, R>(
  run: (items: T[]) => Promise<R[]>,
  { max = 200, parallel = 1, alone = true }: { max?: number; parallel?: number; alone?: boolean } = {},
) {
  const waiting: Waiting<T, R>[] = [];
  let running = 0;
  let scheduled = false;

  async function flush() {
    const group = waiting.splice(0, max);
    if (!group.length) return;
    running++;
    try {
      const results = await run(group.map((w) => w.item));
      group.forEach((w, i) => {
        w.resolve(results[i] as R);
      });
    } catch (err) {
      if (group.length === 1 || !alone) for (const w of group) w.reject(err);
      else
        for (const w of group) {
          try {
            const [result] = await run([w.item]);
            w.resolve(result as R);
          } catch (one) {
            w.reject(one);
          }
        }
    } finally {
      running--;
      schedule();
    }
  }

  function schedule() {
    if (scheduled || running >= parallel || !waiting.length) return;
    scheduled = true;
    // After the current round of callbacks, so items arriving together leave together.
    setImmediate(() => {
      scheduled = false;
      void flush();
      schedule();
    });
  }

  return (item: T) =>
    new Promise<R>((resolve, reject) => {
      waiting.push({ item, resolve, reject });
      schedule();
    });
}

/** Runs work with the same key one after another, in the order it was asked for; other keys side by side. */
export function createInOrder() {
  const last = new Map<string, Promise<unknown>>();
  return <R>(key: string, work: () => Promise<R>): Promise<R> => {
    // Whether the one before worked or failed, this one goes next.
    const mine = (last.get(key) ?? Promise.resolve()).then(work, work);
    last.set(key, mine);
    const done = () => {
      if (last.get(key) === mine) last.delete(key);
    };
    mine.then(done, done);
    return mine;
  };
}
