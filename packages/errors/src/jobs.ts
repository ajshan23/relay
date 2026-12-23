import { asError, reportError } from "./index";
import { rootCause } from "./privacy";

/*
 * Errors in background jobs. A job that failed once and will be tried again isn't news; one that gave up
 * is. And some failures are answers, not errors (a number that isn't on WhatsApp): the job says so by
 * throwing BullMQ's UnrecoverableError, which is only logged. Where one of those is a real problem, the
 * job reports it itself.
 */

type Job = { id?: string; name: string; data: unknown; attemptsMade: number; opts: { attempts?: number } };
/** A BullMQ worker, or anything with its events. */
type Watched = {
  name: string;
  on(event: "failed", listener: (job: Job | undefined, error: Error) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

export function watchJobs(
  worker: Watched,
  {
    area,
    about = () => ({}),
  }: {
    area: string;
    /** The business and ids in a job's data. Ids only. */
    about?: (data: never) => {
      orgId?: string | null;
      ids?: Record<string, string | number | null | undefined>;
    };
  },
) {
  worker.on("failed", (job, thrown) => {
    const error = asError(thrown);
    const known = job ? about(job.data as never) : {};
    const what = `[${area}] ${job?.name ?? "job"} ${job?.id ?? ""}`;
    if (error.name === "UnrecoverableError") {
      console.warn(`${what}: ${error.message}`);
      return;
    }
    const tries = job?.opts.attempts ?? 1;
    if (job && job.attemptsMade < tries) {
      console.warn(`${what}: try ${job.attemptsMade} of ${tries} failed: ${error.message}`);
      return;
    }
    const cause = rootCause(error) as Error & { code?: unknown };
    reportError(error, {
      area,
      orgId: known.orgId,
      ids: { job: job?.id, ...known.ids },
      // One problem per kind of job and kind of error, whichever message it was about.
      group: `${job?.name ?? "job"} ${cause.name}${cause.code === undefined ? "" : ` ${String(cause.code)}`}`,
    });
  });
  // The queue's own connection. Without a listener these would end the process.
  worker.on("error", (error) =>
    reportError(error, {
      area: "queues",
      ids: { queue: worker.name },
      group: `connection ${(error as Error & { code?: string }).code ?? error.name}`,
    }),
  );
}
