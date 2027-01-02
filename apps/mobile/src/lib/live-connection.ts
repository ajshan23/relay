import { fetch } from "expo/fetch";
import * as Network from "expo-network";
import { AppState, Platform } from "react-native";
import { authClient, signOut } from "./auth";
import { theDemo } from "./demo";
import { createEventReader } from "./event-reader";
import { SERVER_URL } from "./server";

/*
 * The live connection to GET /api/events (Server-Sent Events), as apps/web's inbox/live-connection.ts has in
 * a browser. A phone has no EventSource, and it's put away many times a day: the connection closes when the
 * app does and comes back with the last event it had, so the server sends just what was missed.
 */

/** The server says "still here" every 25 s; this long without a word means the connection is dead. */
const SILENT_MS = 60_000;
/** The server keeps events for 5 minutes; away longer than this, everything is loaded again. */
const KEPT_MS = 4 * 60_000;

export type LiveState = "connecting" | "live";

export function connectLive({
  branchId,
  onEvent,
  onMissed,
  onState,
}: {
  branchId: string;
  onEvent: (type: string, data: string) => void;
  /** Events were lost: load everything again. */
  onMissed: () => void;
  onState: (state: LiveState) => void;
}): () => void {
  const demo = theDemo();
  if (demo) {
    onState("live");
    return demo.listen(onEvent);
  }
  let stopped = false;
  let current: AbortController | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  /** The last event's place in the server's log, and when the server was last heard. */
  let place = "";
  let heardAt = 0;
  /** What's on screen was loaded before this connection: anything between must be replayed or fetched. */
  let behind = false;

  function hear(event: { type: string; data: string; id: string }) {
    if (event.id) place = event.id;
    if (event.type === "ping") return;
    if (event.type !== "ready") return onEvent(event.type, event.data);
    failures = 0;
    onState("live");
    let resync = true;
    try {
      resync = (JSON.parse(event.data) as { resync?: boolean }).resync !== false;
    } catch {
      // An odd greeting: load again to be safe.
    }
    if (behind && resync) onMissed();
    behind = true;
  }

  async function read(connection: AbortController) {
    const since = place && Date.now() - heardAt < KEPT_MS ? `&since=${encodeURIComponent(place)}` : "";
    const res = await fetch(`${SERVER_URL}/api/events?branch=${encodeURIComponent(branchId)}${since}`, {
      headers: { accept: "text/event-stream", cookie: await authClient.getCookie() },
      credentials: Platform.OS === "web" ? "include" : "omit",
      signal: connection.signal,
    });
    if (res.status === 401) {
      stopped = true;
      void signOut();
      return;
    }
    if (!res.ok || !res.body) throw new Error(`live updates: ${res.status}`);
    const reader = res.body.getReader();
    const next = createEventReader(hear);
    for (;;) {
      const { done, value } = await reader.read();
      if (done || connection.signal.aborted) return;
      heardAt = Date.now();
      next(value);
    }
  }

  async function open() {
    clearTimeout(retry);
    if (stopped || current) return;
    const connection = new AbortController();
    current = connection;
    const openedAt = Date.now();
    const watch = setInterval(() => {
      if (Date.now() - Math.max(heardAt, openedAt) > SILENT_MS) connection.abort();
    }, 10_000);
    try {
      await read(connection);
    } catch {
      // No connection, or it broke: tried again below.
    }
    clearInterval(watch);
    if (current !== connection) return;
    current = null;
    if (stopped) return;
    onState("connecting");
    // Sooner at first, then up to half a minute apart; never everyone in the same second.
    failures++;
    retry = setTimeout(open, Math.min(30_000, 500 * 2 ** failures) * (0.5 + Math.random() / 2));
  }

  function close() {
    clearTimeout(retry);
    const was = current;
    current = null;
    was?.abort();
  }

  const app = AppState.addEventListener("change", (state) => {
    if (state === "background") close();
    else if (state === "active") {
      failures = 0;
      void open();
    }
  });
  // Off the network, or from Wi-Fi to mobile data: the old connection is dead, but wouldn't say so for a
  // minute. A new one costs little, as it goes on from the last event.
  let networkType: Network.NetworkState["type"];
  const network = Network.addNetworkStateListener((state) => {
    const moved = networkType !== undefined && state.type !== networkType;
    networkType = state.type;
    if (state.isConnected === false || moved) {
      close();
      onState("connecting");
    }
    if (state.isConnected === false || AppState.currentState === "background") return;
    failures = 0;
    void open();
  });
  onState("connecting");
  void open();

  return () => {
    stopped = true;
    close();
    app.remove();
    network.remove();
  };
}
