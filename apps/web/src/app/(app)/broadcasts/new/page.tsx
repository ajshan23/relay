import { NewBroadcast } from "@/components/broadcasts/new-broadcast";

export const metadata = { title: "New broadcast" };

export const instant = false;

export default function Page() {
  return <NewBroadcast />;
}
