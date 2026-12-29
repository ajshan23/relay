import type { Metadata, Viewport } from "next";
import { VisitorChat } from "@/components/webchat/visitor-chat";

/** The chat on businesses' websites (in a frame, see public/chat.js), or on its own from a link. */
export const metadata: Metadata = {
  title: "Chat",
  description: "Chat with us.",
  robots: { index: false, follow: false, nocache: true },
};

/** The message box stays above the phone's keyboard, and typing doesn't zoom the page. */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export default function Page() {
  // Light for everyone, whatever they chose in Relay: it sits on a business's page, in their colour.
  return (
    <div className="light h-dvh bg-background text-foreground">
      <VisitorChat />
    </div>
  );
}
