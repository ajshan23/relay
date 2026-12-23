"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { useMe } from "@/lib/me";
import { type Agent, useAskAgent, useTools } from "./queries";
import { ShareLinkButton } from "./share-link";
import { TestChatPanel, useTestChat } from "./test-chat";

/*
 * Try: a pretend WhatsApp chat with the agent (test-chat.tsx). Beside it, what the agent did for the
 * last answer: what it found, which tools it used, and what the answer cost.
 */

export function TryView({
  agent,
  aiReady,
  canManage,
}: {
  agent: Agent;
  aiReady: boolean;
  canManage: boolean;
}) {
  const { me } = useMe();
  const chat = useTestChat({
    name: agent.name,
    handoffMessage: agent.handoff.message,
    ask: useAskAgent(agent.id),
  });
  const { last } = chat;
  // The business's own tools by the name the agent calls them (MCP ones are "server__tool").
  const ownTools = useTools(agent.id).data?.tools ?? [];
  const stepWords = (name: string) => {
    const [server, mcpTool] = name.split("__");
    const own = ownTools.find((t) => t.name === (mcpTool ? server : name));
    return toolWords[name] ?? (own ? `Used ${own.title}${mcpTool ? ` (${mcpTool})` : ""}` : name);
  };

  if (!aiReady)
    return (
      <EmptyState
        icon={<Icon name="sparkles" />}
        title="The AI isn't switched on yet"
        description="Once the server has an AI key, you can chat with your agent here."
      />
    );

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col gap-3">
        <TestChatPanel agent={agent} chat={chat} />
        {canManage ? (
          <ShareLinkButton
            agent={agent}
            businessName={me.organization?.name ?? "our business"}
            className="self-start"
          />
        ) : null}
      </div>

      <Section title="What it did" description="For the last answer." as="h3">
        {!last ? (
          <p className="text-[13px] text-muted-foreground">
            Send a message to see what {agent.name} looked up.
          </p>
        ) : (
          <div className="flex flex-col gap-4 text-[13px]">
            <div className="flex flex-col gap-2">
              <span className="font-medium">Knowledge it used</span>
              {last.knowledge.length ? (
                last.knowledge.map((k) => (
                  <Panel
                    key={`${k.source}:${k.text.slice(0, 40)}`}
                    padding="sm"
                    className="flex flex-col gap-1"
                  >
                    <span className="font-medium">{k.source}</span>
                    <span className="line-clamp-4 text-muted-foreground">{k.text}</span>
                  </Panel>
                ))
              ) : (
                <span className="text-muted-foreground">
                  {last.tools.some((t) => t.name === "search_knowledge")
                    ? "It searched but found nothing."
                    : "It didn't need to look anything up."}
                </span>
              )}
            </div>
            {last.tools.length ? (
              <div className="flex flex-col gap-1">
                <span className="font-medium">Steps</span>
                <ul className="flex flex-col gap-1 text-muted-foreground">
                  {last.tools.map((t, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: steps of one answer, in order, never reordered
                    <li key={i} className="flex items-center gap-1.5">
                      <Icon name={t.ok ? "check" : "warning"} size="sm" />
                      {stepWords(t.name)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex flex-col gap-1">
              <span className="font-medium">Cost</span>
              <span className="text-muted-foreground">
                {formatUsd(last.usage.reduce((n, u) => n + u.costMicros, 0) / 1_000_000)} ·{" "}
                {last.usage.reduce((n, u) => n + u.inputTokens + u.outputTokens, 0).toLocaleString()} tokens ·{" "}
                {(last.usage.reduce((n, u) => n + u.latencyMs, 0) / 1000).toFixed(1)} s. Tests don't use
                credits.
              </span>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

const toolWords: Record<string, string> = {
  search_knowledge: "Searched its knowledge",
  update_contact: "Would save to the contact card",
  find_times: "Looked for free times",
  my_bookings: "Looked up the customer's bookings",
};

function formatUsd(n: number) {
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}
