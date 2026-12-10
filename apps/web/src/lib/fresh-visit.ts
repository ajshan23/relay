"use client";

import { useEffect, useState } from "react";

/**
 * A key that changes every time the person leaves the page, for forms that must start fresh on each
 * visit. With cacheComponents on, Next keeps a visited page alive in the background (React Activity)
 * and shows it again, state and all, on the next visit: "New template" would reopen on the template
 * just saved. Leaving the page runs effect cleanups, so the key moves on and the form mounts anew when
 * the page shows again. Use it as the form's `key`.
 */
export function useFreshOnEachVisit(): number {
  const [visit, setVisit] = useState(0);
  useEffect(() => () => setVisit((v) => v + 1), []);
  return visit;
}
