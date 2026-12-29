import { WebsiteChatPage } from "@/components/settings/website-chat";

/** Driven by the id in the address and live data: nothing to prerender. */
export const instant = false;

export default async function Page({ params }: PageProps<"/settings/channels/website/[id]">) {
  const { id } = await params;
  return <WebsiteChatPage id={id} />;
}
