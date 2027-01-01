import type { PushNews } from "@relay/core/push";
import { reportError } from "@relay/errors";
import type { Queue } from "bullmq";

export type PushTestJob = { deviceId: string };
/** Expo's ids of what was sent, and the phone each went to. */
export type PushReceiptsJob = { sent: { id: string; deviceId: string }[] };
/** Which phones a call rings on, to tell them how it went. `looks`: how often it was looked at so far. */
export type PushCallJob = { callId: string; deviceIds: string[]; looks: number };
export type PushJob = PushNews | PushTestJob | PushReceiptsJob | PushCallJob;

/** Tells the team's phones, in the background. Never throws: a message counts without its notification. */
export type TellPhones = (news: PushNews) => Promise<void>;

export function createTellPhones(queue: Queue<PushJob>): TellPhones {
  return async (news) => {
    const about = news.callId
      ? `call_${news.callId}`
      : news.messageId
        ? `${news.why}_${news.messageId}`
        : `${news.why === "not_sent" ? "not_sent" : "handoff"}_${news.conversationId}_${Math.floor(Date.now() / 10_000)}`;
    await queue
      .add("tell", news, {
        // A retried webhook tells the same news: once is enough.
        jobId: about,
        attempts: 4,
        backoff: { type: "exponential", delay: 2_000 },
        removeOnComplete: { age: 3600 },
        removeOnFail: { age: 24 * 3600 },
      })
      .catch((err) =>
        reportError(err, {
          area: "phone notifications",
          orgId: news.organizationId,
          ids: { conversationId: news.conversationId },
          group: "not queued",
        }),
      );
  };
}
