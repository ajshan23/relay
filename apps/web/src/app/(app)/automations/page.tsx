import { AutomationsPage } from "@/components/automations/list";

export const metadata = { title: "Automations" };

/** Driven by the URL (?view=) and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <AutomationsPage />;
}
