import type { ConversationDetail } from "@relay/core/inbox-types";
import {
  detailLabel,
  fillVariables,
  type TemplateContent,
  type TemplatePurpose,
  type TemplateStatus,
  type TemplateVariable,
  templateMessageContent,
  templateVariables,
} from "@relay/core/templates";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

/** The parts of a template the app uses. Writing and publishing them stays on the website. */
export type Template = {
  id: string;
  name: string;
  slug: string;
  language: string;
  purpose: TemplatePurpose;
  content: TemplateContent;
  variables: TemplateVariable[];
  channels: { channelId: string; status: TemplateStatus }[];
};

export function useTemplates() {
  return useQuery({
    queryKey: ["templates"],
    queryFn: async () => (await api<{ templates: Template[] }>("/templates")).templates,
    staleTime: 60_000,
  });
}

/** The ones approved for this chat's channel, and how many still wait for approval. */
export function templatesFor(all: Template[], channelId: string, q = "") {
  const on = (status: TemplateStatus) =>
    all.filter((t) => t.channels.some((c) => c.channelId === channelId && c.status === status));
  const words = q.trim().toLowerCase();
  const ready = on("ready");
  return {
    ready,
    found: words ? ready.filter((t) => `${t.name} ${t.content.body}`.toLowerCase().includes(words)) : ready,
    waiting: on("in_review").length,
  };
}

/** What Relay can fill in by itself, as on the website. */
export function knownValues(
  d: ConversationDetail,
  template: Template,
  business: string,
): Record<string, string> {
  const first = d.conversation.kind === "direct" ? (d.conversation.title.split(" ")[0] ?? "") : "";
  const known: Record<string, string> = {
    // A number isn't a name.
    ...(first && !/^\+?\d/.test(first) ? { customer_name: first } : {}),
    business_name: business,
    ...(d.branch ? { branch: d.branch.name } : {}),
  };
  return Object.fromEntries(templateVariables(template.content).map((n) => [n, known[n] ?? ""]));
}

/** The message as it will read. What's still empty shows its name: "[Appointment time]". */
export function previewContent(template: Template, values: Record<string, string>) {
  const shown = Object.fromEntries(
    templateVariables(template.content).map((n) => [n, values[n]?.trim() || `[${detailLabel(n)}]`]),
  );
  return templateMessageContent(template, shown);
}

/** The words of a template with its details by name, for a list: "Hi [Customer name], …". */
export const bodyWords = (t: Template) =>
  fillVariables(
    t.content.body,
    Object.fromEntries(templateVariables(t.content).map((n) => [n, `[${detailLabel(n)}]`])),
  ).replace(/\s+/g, " ");
