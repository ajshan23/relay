import type { Metadata } from "next";
import { StartPage } from "@/components/start/start-page";

export const metadata: Metadata = { title: "Meet Mira · Relay" };

/** Driven by the URL and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <StartPage />;
}
