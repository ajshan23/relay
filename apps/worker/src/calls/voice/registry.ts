import type { Bridge } from "./bridge";

/**
 * Calls the AI agent is on right now, in this worker (one worker per database). A customer's hang-up
 * (the terminate webhook) finds its bridge here and closes it.
 */
export const liveBridges = new Map<string, Bridge>();
