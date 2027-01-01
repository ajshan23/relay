/*
 * Expo's push service: hands notifications to Apple and Google. One request takes up to 100. What it answers at
 * once is only "taken"; whether Apple or Google took it is in the receipts, a while later.
 * https://docs.expo.dev/push-notifications/sending-notifications/
 */

export type PushMessage = {
  to: string;
  title: string;
  body: string;
  data: Record<string, string | null>;
  /** "ring.wav" is in the app, and rings for half a minute. */
  sound: "default" | "ring.wav" | null;
  badge: number;
  /** iPhone: messages of one chat are stacked. */
  threadId: string;
  /** The same news twice (a retried job) shows once. */
  collapseId: string;
  tag: string;
  /** Android: "messages" makes a sound, "calls" rings, "quiet" doesn't. The app makes them. */
  channelId: "messages" | "calls" | "quiet";
  /** iPhone: "passive" waits in the list without lighting up the screen. */
  interruptionLevel: "active" | "passive";
  priority: "high" | "normal";
  /** The buttons under it (the app makes the category "reply"). */
  categoryId?: "reply";
  ttl: number;
  /** iPhone: also wakes the app for a moment without showing it, to keep its widget right. */
  _contentAvailable?: boolean;
};

type Outcome = { status: "ok"; id?: string } | { status: "error"; message: string; error: string | null };

export type ExpoPush = {
  /** One outcome per message, in order. Throws when the whole request failed, to be tried again. */
  send(messages: PushMessage[]): Promise<Outcome[]>;
  receipts(ids: string[]): Promise<Map<string, Outcome>>;
};

const MOST_AT_ONCE = 100;

export function createExpoPush(o: { url: string; accessToken?: string }): ExpoPush {
  async function ask(path: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${o.url}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...(o.accessToken ? { authorization: `Bearer ${o.accessToken}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const answer = (await res.json().catch(() => null)) as {
      data?: unknown;
      errors?: { code?: string; message?: string }[];
    } | null;
    if (!res.ok || !answer || answer.errors?.length)
      throw new Error(
        `Expo push ${res.status}: ${answer?.errors?.map((e) => `${e.code} ${e.message}`).join("; ") ?? "no answer"}`,
      );
    return answer.data;
  }
  const outcome = (t: {
    status?: string;
    id?: string;
    message?: string;
    details?: { error?: string };
  }): Outcome =>
    t.status === "ok"
      ? { status: "ok", id: t.id }
      : { status: "error", message: t.message ?? "unknown", error: t.details?.error ?? null };

  return {
    async send(messages) {
      const out: Outcome[] = [];
      for (let i = 0; i < messages.length; i += MOST_AT_ONCE) {
        const some = messages.slice(i, i + MOST_AT_ONCE);
        const data = (await ask("/send", some)) as Parameters<typeof outcome>[0][];
        some.forEach((_, k) => {
          out.push(outcome(data?.[k] ?? {}));
        });
      }
      return out;
    },
    async receipts(ids) {
      const found = new Map<string, Outcome>();
      for (let i = 0; i < ids.length; i += 300) {
        const data = (await ask("/getReceipts", { ids: ids.slice(i, i + 300) })) as Record<
          string,
          Parameters<typeof outcome>[0]
        >;
        for (const [id, r] of Object.entries(data ?? {})) found.set(id, outcome(r));
      }
      return found;
    },
  };
}
