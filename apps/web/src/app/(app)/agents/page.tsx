import { AgentsPage } from "@/components/agents/agents-page";

export const metadata = { title: "AI agent" };

/** Driven by the URL (?view=) and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <AgentsPage />;
}
