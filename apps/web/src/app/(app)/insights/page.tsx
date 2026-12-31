import { InsightsPage } from "@/components/insights/insights-page";

export const metadata = { title: "Insights" };

/** Driven by the URL (?view=, ?from=&to=) and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <InsightsPage />;
}
