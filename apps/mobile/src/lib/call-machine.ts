/*
 * One WhatsApp voice call at a time on this phone: ringing, answering, calling, talking and hanging up, as on the
 * website (apps/web components/calls). What carries the sound and what asks Relay are handed in, so this can be
 * tested without either.
 */

export type CallInfo = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  status: string;
  ringingAt: string;
  contactName: string;
  channelName: string | null;
  /** How to reach the customer's phone, while it rings. */
  offerSdp?: string | null;
  /** A call we placed: the same, once they picked up. */
  answerSdp?: string | null;
};
export type CallNews = { callId: string; status: string; direction: "inbound" | "outbound" };

export type LineState = "connected" | "failed";
export type Line = {
  offer: () => Promise<string>;
  answer: (offer: string) => Promise<string>;
  accept: (answer: string) => Promise<void>;
  mute: (on: boolean) => void;
  speaker: (on: boolean) => void;
  close: () => void;
};
/** The person didn't allow the microphone. */
export class NoMicrophone extends Error {}

export type LiveCall = {
  /** Null until Relay knows about a call we place. */
  id: string | null;
  conversationId: string;
  name: string;
  outbound: boolean;
  state: "calling" | "ringing" | "connecting" | "talking";
  /** When the talking started. */
  since: number | null;
  muted: boolean;
  speaker: boolean;
};
export type CallsNow = {
  ringing: CallInfo[];
  live: LiveCall | null;
  /** How the last one ended, until it's put away. */
  over: { name: string; words: string } | null;
};

/** A customer's call can be picked up for about a minute. */
export const RING_MS = 60_000;
const OVER = new Set(["ended", "missed", "rejected", "failed"]);

export type CallsServer = {
  live: () => Promise<CallInfo[]>;
  call: (id: string) => Promise<CallInfo>;
  place: (conversationId: string, sdp: string) => Promise<CallInfo>;
  answer: (id: string, sdp: string) => Promise<unknown>;
  decline: (id: string) => Promise<unknown>;
  hangup: (id: string) => Promise<unknown>;
};

export function createCalls({
  server,
  openLine,
  now = Date.now,
}: {
  server: CallsServer;
  openLine: (onState: (state: LineState) => void) => Promise<Line>;
  now?: () => number;
}) {
  let state: CallsNow = { ringing: [], live: null, over: null };
  const listeners = new Set<() => void>();
  /** Calls this person doesn't want to hear here any more. */
  const put = new Set<string>();
  /** What belongs to the call on screen. Another call is another one of these, so late answers find nothing. */
  type Turn = { line: Line | null; told: boolean; accepted: boolean };
  let turn: Turn | null = null;
  /** Hung up, or another call by now. */
  const gone = (mine: Turn) => turn !== mine;

  function set(next: Partial<CallsNow>) {
    state = { ...state, ...next };
    for (const l of listeners) l();
  }
  const live = (part: Partial<LiveCall>) => state.live && set({ live: { ...state.live, ...part } });
  const quiet = (id: string) => set({ ringing: state.ringing.filter((c) => c.id !== id) });
  const fresh = (c: CallInfo) => now() - Date.parse(c.ringingAt) < RING_MS;

  /** The sound stops and the call leaves the screen; `words` say how it ended. */
  function close(words: string | null) {
    turn?.line?.close();
    turn = null;
    set({ live: null, over: words && state.live ? { name: state.live.name, words } : null });
  }

  function begin(call: LiveCall): Turn {
    const mine: Turn = { line: null, told: false, accepted: false };
    turn = mine;
    set({ live: call, over: null });
    return mine;
  }

  /** Opens the microphone and the line. Null when the person hung up meanwhile. */
  async function lineFor(mine: Turn): Promise<Line | null> {
    const line = await openLine((s) => {
      if (gone(mine)) return;
      if (s === "connected") live({ state: "talking", since: state.live?.since ?? now() });
      else void hangup("The connection was lost");
    });
    if (gone(mine)) {
      line.close();
      return null;
    }
    mine.line = line;
    return line;
  }

  async function rings(id: string) {
    if (put.has(id) || state.live?.id === id) return;
    // Not ours to answer, or gone: nothing rings.
    const call = await server.call(id).catch(() => null);
    if (call?.status !== "ringing" || call.direction !== "inbound" || !fresh(call)) return;
    if (put.has(id) || state.live?.id === id || state.ringing.some((c) => c.id === id)) return;
    set({ ringing: [...state.ringing, call] });
  }

  /** Looks how the call on screen is doing: after news about it, and now and then in case news was missed. */
  async function check() {
    const mine = turn;
    const id = state.live?.id;
    if (!mine || !id) return;
    const call = await server.call(id).catch(() => null);
    if (gone(mine) || !call) return;
    if (OVER.has(call.status)) {
      const name = state.live?.name ?? "";
      const words: Record<string, string> = state.live?.outbound
        ? {
            missed: `${name} didn't answer`,
            rejected: `${name} declined`,
            failed: "The call didn't go through",
          }
        : { failed: "The call dropped" };
      return close(words[call.status] ?? "Call ended");
    }
    if (call.status !== "active" || call.direction !== "outbound" || mine.accepted) return;
    mine.accepted = true;
    if (state.live?.state !== "talking") live({ state: "connecting" });
    try {
      if (!call.answerSdp) throw new Error("WhatsApp sent no way to reach them.");
      await mine.line?.accept(call.answerSdp);
    } catch {
      if (!gone(mine)) await hangup("The call couldn't connect");
    }
  }

  async function hangup(words = "Call ended") {
    const mine = turn;
    const call = state.live;
    if (!mine || !call) return;
    close(words);
    // A call nobody heard from us about yet rings on for the rest of the team.
    if (call.id && mine.told) await server.hangup(call.id).catch(() => undefined);
  }

  return {
    now: () => state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },

    /** News from Relay about any call. */
    heard: async (news: CallNews) => {
      if (news.direction === "inbound" && news.status === "ringing") return rings(news.callId);
      if (state.ringing.some((c) => c.id === news.callId)) quiet(news.callId);
      if (state.live?.id !== news.callId) return;
      if (news.direction === "outbound" && news.status === "ringing" && state.live.state === "calling")
        return live({ state: "ringing" });
      return check();
    },
    /** The app came to the front: what rings right now? */
    look: async () => {
      const calls = await server.live().catch(() => null);
      if (!calls) return;
      const ringing = calls.filter((c) => c.status === "ringing").map((c) => c.id);
      // One that stopped while nobody told us.
      for (const c of state.ringing) if (!ringing.includes(c.id)) quiet(c.id);
      await Promise.all(ringing.map(rings));
    },
    check,
    /** A minute is over: it stopped ringing, even if the end never reached us. */
    tidy: () => {
      if (state.ringing.some((c) => !fresh(c))) set({ ringing: state.ringing.filter(fresh) });
    },

    /** Picks up. Throws in words when it didn't work. */
    answer: async (id: string) => {
      const ring = state.ringing.find((c) => c.id === id);
      if (!ring || turn) return;
      const mine = begin({
        id,
        conversationId: ring.conversationId,
        name: ring.contactName,
        outbound: false,
        state: "connecting",
        since: null,
        muted: false,
        speaker: false,
      });
      try {
        const call = await server.call(id);
        if (gone(mine)) return;
        if (call.status !== "ringing" || !call.offerSdp) throw new Error("This call isn't ringing any more.");
        const line = await lineFor(mine);
        if (!line) return;
        const sdp = await line.answer(call.offerSdp);
        if (gone(mine)) return;
        mine.told = true;
        await server.answer(id, sdp);
        quiet(id);
        // Hung up while WhatsApp was being told: then it has to hear that too.
        if (gone(mine)) await server.hangup(id).catch(() => undefined);
      } catch (err) {
        // Without the microphone it rings on, here and for the team: it can be allowed and tried again.
        if (!(err instanceof NoMicrophone)) quiet(id);
        if (gone(mine)) return;
        close(null);
        throw err;
      }
    },
    /** Says no for the whole team: the customer hears that you're busy. */
    decline: async (id: string) => {
      put.add(id);
      quiet(id);
      await server.decline(id).catch(() => undefined);
    },
    /** Stops ringing here only. */
    ignore: (id: string) => {
      put.add(id);
      quiet(id);
    },

    /** Calls a chat's customer. Throws in words when it didn't work. */
    call: async ({ conversationId, name }: { conversationId: string; name: string }) => {
      if (turn) return;
      const mine = begin({
        id: null,
        conversationId,
        name,
        outbound: true,
        state: "calling",
        since: null,
        muted: false,
        speaker: false,
      });
      try {
        const line = await lineFor(mine);
        if (!line) return;
        const sdp = await line.offer();
        if (gone(mine)) return;
        mine.told = true;
        const placed = await server.place(conversationId, sdp);
        if (gone(mine)) return void (await server.hangup(placed.id).catch(() => undefined));
        live({ id: placed.id });
        // They may have picked up before Relay's answer was here.
        await check();
      } catch (err) {
        if (gone(mine)) return;
        close(null);
        throw err;
      }
    },
    hangup: () => hangup(),
    mute: (on: boolean) => {
      turn?.line?.mute(on);
      live({ muted: on });
    },
    speaker: (on: boolean) => {
      turn?.line?.speaker(on);
      live({ speaker: on });
    },
    putAway: () => set({ over: null }),
  };
}

/** "0:07", "12:30" or "1:02:03". */
export function callLength(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
