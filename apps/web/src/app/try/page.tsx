import type { Metadata, Viewport } from "next";
import { TryPage } from "@/components/try/try-page";

/** The same words for every link: what's behind one is never in the page's address or preview. */
export const metadata: Metadata = {
  title: "Try the AI agent · Relay",
  description: "A test chat with a business's AI agent. Nothing is sent to anyone.",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

/** The chat stays above the phone's keyboard. */
export const viewport: Viewport = { interactiveWidget: "resizes-content" };

export default function Page() {
  return <TryPage />;
}
