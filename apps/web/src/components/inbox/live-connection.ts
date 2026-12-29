/*
 * One live connection to /api/events for all of a person's Relay tabs in this browser (per branch). A
 * browser allows few connections to one site, so with a connection per tab a handful of tabs could stop
 * the whole app. One tab holds the connection (a Web Lock decides which) and passes every event on to the
 * others; when it closes, another takes over from the event it had last. Without locks or channels, or
 * when the holder goes silent, a tab simply connects by itself.
 */

/** The server says "still here" every 25 s; this long without a word means the holder is gone or stuck. */
const SILENT_MS = 70_000;
/** The server keeps events for 5 minutes; away longer than this, everything is loaded again. */
const KEPT_MS = 4 * 60_000;

const types = [
  "ready",
  "ping",
  "conversation.updated",
  "message.updated",
  "conversation.read",
  "team.needed",
  "template.updated",
  "mention",
  "call.updated",
  "presence",
] as const;

type Passed = { type: string; data: string; id: string } | { hello: true };

export function connectLive({
  person,
  branchId,
  onEvent,
  onMissed,
}: {
  /** Whose connection: another account in the same browser never shares it. */
  person: string;
  branchId: string;
  onEvent: (type: string, data: string) => void;
  /** Events were lost: load everything again. */
  onMissed: () => void;
}): () => void {
  const name = `relay-live:${person}:${branchId}`;
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  /** The last event's place in the server's log. */
  let place = "";
  let heardAt = Date.now();
  /** What's on screen was loaded before this connection: anything between must be fetched or replayed. */
  let behind = false;
  let channel: BroadcastChannel | null = null;

  const hear = (type: string, data: string, id: string) => {
    heardAt = Date.now();
    if (id) place = id;
    if (type === "ping") return;
    if (type === "ready") {
      let resync = true;
      try {
        resync = (JSON.parse(data) as { resync?: boolean }).resync !== false;
      } catch {
        // An odd greeting: load again to be safe.
      }
      if (behind && resync) onMissed();
      behind = true;
      return;
    }
    onEvent(type, data);
  };

  /** Opens the stream; `pass` hands every event to the other tabs too. */
  const open = (pass: boolean) => {
    if (stopped) return;
    const since = place && Date.now() - heardAt < KEPT_MS ? `&since=${encodeURIComponent(place)}` : "";
    source = new EventSource(`/api/events?branch=${encodeURIComponent(branchId)}${since}`);
    for (const type of types)
      source.addEventListener(type, ((e: MessageEvent<string>) => {
        hear(type, e.data, e.lastEventId);
        if (pass) channel?.postMessage({ type, data: e.data, id: e.lastEventId } satisfies Passed);
      }) as EventListener);
    source.onerror = () => {
      // The browser retries on its own unless the stream was refused (closed); then retry later.
      if (source?.readyState !== EventSource.CLOSED) return;
      source.close();
      clearTimeout(retry);
      // A random wait, so after a restart everyone's tabs don't come back at the same moment.
      retry = setTimeout(() => open(pass), 1_000 + Math.random() * 5_000);
    };
  };

  if (typeof BroadcastChannel === "undefined" || !navigator.locks) {
    open(false);
    return () => {
      stopped = true;
      source?.close();
      clearTimeout(retry);
    };
  }

  const asked = new AbortController();
  let release: (() => void) | undefined;
  let holding = false;
  channel = new BroadcastChannel(name);
  channel.onmessage = (e: MessageEvent<Passed>) => {
    if ("hello" in e.data) {
      // A new tab: tell it how far we are, so it can take over without a gap.
      if (holding && place) channel?.postMessage({ type: "ping", data: "{}", id: place } satisfies Passed);
      return;
    }
    // With a stream of its own, a tab has heard this already.
    if (!source) hear(e.data.type, e.data.data, e.data.id);
  };

  // Listening to another tab from here on: its next "load again" is ours too.
  const listening = setTimeout(() => {
    if (!holding) behind = true;
  }, 500);
  const askedAt = Date.now();
  navigator.locks
    .request(name, { signal: asked.signal }, () => {
      if (stopped) return;
      holding = true;
      // Waited for another tab to close: something may have happened in between.
      if (Date.now() - askedAt > 500) behind = true;
      if (source) {
        // It had connected by itself; from now on it passes events on.
        source.close();
        source = null;
        clearTimeout(retry);
      }
      open(true);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    })
    .catch(() => {
      // Stopped while waiting, or locks don't work here: then connect alone.
      if (!stopped && !source) open(false);
    });
  channel.postMessage({ hello: true } satisfies Passed);

  const watch = setInterval(() => {
    if (holding || source || Date.now() - heardAt < SILENT_MS) return;
    behind = true;
    open(false);
  }, 20_000);

  return () => {
    stopped = true;
    clearInterval(watch);
    clearTimeout(listening);
    clearTimeout(retry);
    source?.close();
    asked.abort();
    release?.();
    channel?.close();
  };
}
