import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Keyboard } from "react-native";
import { LockScreen } from "@/components/lock-screen";
import { askOwner } from "./device-lock";
import { type LockSetting, locksAfter, readLock } from "./lock-rules";
import { LOCK_KEY, storage } from "./storage";

/*
 * An optional lock: whoever opens Relay on this phone first shows their face, finger or the phone's code. It's
 * this phone's own choice and off until somebody turns it on. It only keeps the screen: the session is in the
 * phone's secure storage either way.
 */

type Lock = {
  setting: LockSetting | null;
  /** Turns it on, changes it, or off with null. Asks who it is first; false when they aren't or said no. */
  change: (setting: LockSetting | null) => Promise<boolean>;
};
const LockContext = createContext<Lock | null>(null);

export function useLock(): Lock {
  const lock = useContext(LockContext);
  if (!lock) throw new Error("useLock must be used inside <LockProvider>");
  return lock;
}

export function LockProvider({ children }: { children: ReactNode }) {
  const [setting, setSetting] = useState(() => readLock(storage.getItem(LOCK_KEY)));
  const [locked, setLocked] = useState(() => !!setting);
  /** Not in front: what's on screen stays out of the phone's list of open apps. */
  const [away, setAway] = useState(false);
  /** Each time somebody leaves and comes back it may ask by itself again. */
  const [visit, setVisit] = useState(0);
  const leftAt = useRef<number | null>(null);
  const now = useRef(setting);
  now.current = setting;

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const kept = now.current;
      // "inactive" is also the phone's own question over the app, so only "background" counts as leaving.
      if (state === "background") {
        leftAt.current ??= Date.now();
        setVisit((n) => n + 1);
        if (kept?.after === 0) setLocked(true);
      }
      if (state === "active") {
        if (kept && leftAt.current !== null && locksAfter(kept, leftAt.current, Date.now())) setLocked(true);
        leftAt.current = null;
      }
      setAway(state !== "active");
    });
    return () => sub.remove();
  }, []);
  const hidden = !!setting && (locked || away);
  useEffect(() => {
    if (hidden) Keyboard.dismiss();
  }, [hidden]);

  const value = useMemo<Lock>(
    () => ({
      setting,
      change: async (next) => {
        const same = !!next === !!setting;
        if (!same && !(await askOwner(next ? "Lock Relay on this phone" : "Turn the lock off"))) return false;
        storage.setItem(LOCK_KEY, next ? String(next.after) : "");
        setSetting(next);
        return true;
      },
    }),
    [setting],
  );
  return (
    <LockContext.Provider value={value}>
      {children}
      {hidden ? (
        <LockScreen locked={locked} away={away} visit={visit} onUnlock={() => setLocked(false)} />
      ) : null}
    </LockContext.Provider>
  );
}
