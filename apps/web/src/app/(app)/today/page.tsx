import { TodayPage } from "@/components/today/today-page";

/** Driven by the URL (?view=) and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <TodayPage />;
}
