"use client";

import { useFreshOnEachVisit } from "@/lib/fresh-visit";
import { BroadcastEditor } from "./editor";

/** A new broadcast, fresh on every visit (Next keeps visited pages alive, with the last one in it). */
export function NewBroadcast() {
  const visit = useFreshOnEachVisit();
  return <BroadcastEditor key={visit} />;
}
