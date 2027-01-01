/** What the widget on the home screen knows. It can't ask for anything itself. */
export type WaitingProps = {
  /** Nobody is signed in: then it knows nothing. */
  signedIn: boolean;
  branchId: string;
  waiting: number;
  /** The longest waits first. None when this phone locks Relay: a name would be readable on a locked phone. */
  chats: { id: string; name: string; since: number }[];
  showNames: boolean;
  /** When this was true, in milliseconds. */
  at: number;
};

export const nobody: WaitingProps = {
  signedIn: false,
  branchId: "",
  waiting: 0,
  chats: [],
  showNames: false,
  at: 0,
};

const MOST = 4;

export function fromToday(
  branchId: string,
  waiting: { id: string; title: string; waitingSince: string | null }[],
  showNames: boolean,
  now: number,
): WaitingProps {
  return {
    signedIn: true,
    branchId,
    waiting: waiting.length,
    chats: waiting
      .slice(0, MOST)
      .map((w) => ({
        id: w.id,
        name: showNames ? w.title : "",
        since: Date.parse(w.waitingSince ?? "") || now,
      })),
    showNames,
    at: now,
  };
}

/** What a notification says about who waits. Each phone hands its parts over in its own way. */
export function newsIn(
  payload: unknown,
): { branchId: string; waiting: number; chatId: string; name: string } | null {
  const p = payload as {
    data?: Record<string, unknown> & { dataString?: string; body?: unknown };
    aps?: { alert?: { title?: unknown } };
    notification?: { title?: unknown } | null;
  } | null;
  const places: unknown[] = [p?.data, p?.data?.body];
  for (const text of [p?.data?.dataString, p?.data?.body])
    if (typeof text === "string")
      try {
        places.push(JSON.parse(text));
      } catch {
        // Not that one.
      }
  const title = p?.aps?.alert?.title ?? p?.notification?.title;
  for (const x of places) {
    const d = x as { waiting?: unknown; branchId?: unknown; conversationId?: unknown } | undefined;
    const waiting = Number(d?.waiting);
    if (
      typeof d?.branchId === "string" &&
      d.waiting !== undefined &&
      Number.isInteger(waiting) &&
      waiting >= 0
    )
      return {
        branchId: d.branchId,
        waiting,
        chatId: typeof d.conversationId === "string" ? d.conversationId : "",
        name: typeof title === "string" ? title : "",
      };
  }
  return null;
}

/** The widget after a notification: the count is the server's, and who just wrote joins the end of the line. */
export function withNews(
  was: WaitingProps,
  news: NonNullable<ReturnType<typeof newsIn>>,
  now: number,
): WaitingProps {
  // It shows one branch; news of another one changes nothing.
  if (!was.signedIn || was.branchId !== news.branchId) return was;
  const known = was.chats.some((c) => c.id === news.chatId);
  const chats =
    known || !news.chatId || was.chats.length >= news.waiting
      ? was.chats
      : [...was.chats, { id: news.chatId, name: was.showNames ? news.name : "", since: now }];
  return { ...was, waiting: news.waiting, chats: chats.slice(0, Math.min(MOST, news.waiting)), at: now };
}

/** When the widget is drawn again by itself: "12 min" has to grow without the app. */
export const redrawAt = (now: number) =>
  [0, 5, 10, 20, 30, 45, 60, 90, 120, 180, 240, 360].map((m) => now + m * 60_000);
