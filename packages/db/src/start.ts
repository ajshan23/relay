import type { StartStep } from "@relay/core/learn";
import type { DbOrTx } from "./executor";
import { startMilestone } from "./schema/agents";

/** Notes the first time a business reaches a step of its first day. Later times change nothing. */
export async function reachedStep(db: DbOrTx, organizationId: string, step: StartStep): Promise<void> {
  await db.insert(startMilestone).values({ organizationId, step }).onConflictDoNothing();
}
