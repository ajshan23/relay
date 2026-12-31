import { TodayPage } from "@/components/today/today-page";

export const metadata = { title: "Today" };

/** Driven by the URL (?view=) and live data: nothing to prerender. */
export const instant = false;

export default function Page() {
  return <TodayPage />;
}
