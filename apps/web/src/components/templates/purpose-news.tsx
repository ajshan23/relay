"use client";

import { type TemplatePurpose, templatePurposes } from "@relay/core/templates";
import { Icon } from "@relay/ui/components/icon";
import { Tag } from "@relay/ui/components/tag";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import type { QueryClient } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  type Notice,
  type Template,
  type TemplateNotice,
  templateNoticesQuery,
  useNoticesSeen,
  useTemplateNotices,
} from "./queries";

/*
 * WhatsApp can move a template to another type by itself, mostly Utility to Marketing, and usually says so
 * a day ahead. That changes the price and who it reaches, so people are told: on Today, on the templates
 * page, on the template, in broadcasts that use it, and with a message on screen when it happens.
 */

const label = (p: TemplatePurpose) => templatePurposes[p].label;
const day = (at: string) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const dayAndTime = (at: string) =>
  new Date(at).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** What happened, in one sentence. */
export function purposeStory(n: Notice, name = "this template") {
  if (n.kind === "moved")
    return `WhatsApp changed ${name} from ${label(n.from)} to ${label(n.to)}${n.at ? ` on ${day(n.at)}` : ""}.`;
  const when = n.at ? ` ${new Date(n.at) > new Date() ? "on" : "from"} ${dayAndTime(n.at)}` : " soon";
  // A one-time code sent as another type isn't moved: WhatsApp refuses it when the day comes.
  return n.to === "login"
    ? `WhatsApp will stop ${name}${when}: it looks like a one-time code, which needs an ${label("login")} template.`
    : `WhatsApp will change ${name} from ${label(n.from)} to ${label(n.to)}${when}.`;
}

/** What it means for the business. */
export function purposeMeans(n: Pick<Notice, "kind" | "to">, several = false) {
  const later = n.kind === "planned";
  if (n.to === "marketing")
    return `You can still send ${several ? "them" : "it"}, but Marketing messages usually cost more, and broadcasts and automations ${later ? "will skip" : "skip"} people who opted out of marketing.`;
  if (n.to === "updates")
    return `Utility messages usually cost less, and they ${later ? "will also reach" : "also reach"} people who opted out of marketing.`;
  return "Make a new template with the Authentication type before then, so your codes keep going out.";
}

function Box({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <section
      aria-label="Template type changes"
      className="flex flex-col gap-3 rounded-lg border border-warning/30 bg-warning-soft/40 p-4 sm:flex-row sm:items-start"
    >
      <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning">
        <Icon name="alert" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">{children}</div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </section>
  );
}

function GotIt({ ids }: { ids: string[] }) {
  const seen = useNoticesSeen();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={seen.isPending}
      onClick={() =>
        seen.mutate(ids, {
          onError: () => notify.error("Couldn't save that", { description: "Check your connection." }),
        })
      }
    >
      Got it
    </Button>
  );
}

const SHOWN = 3;

/** "WhatsApp changed 3 templates to Marketing", until somebody says "Got it". Nothing when there's no news. */
export function PurposeNews() {
  const { data } = useTemplateNotices();
  if (!data?.length) return null;
  const one = data.length === 1 ? data[0] : undefined;
  const all = (key: "kind" | "to", value: string) => data.every((t) => t.notice[key] === value);
  const to = data[0]?.notice.to ?? "marketing";
  const alike = to !== "login" && all("to", to);
  const kind = all("kind", "planned") ? "planned" : "moved";
  const verb = kind === "planned" ? "will change" : all("kind", "moved") ? "changed" : "is changing";
  const title = one
    ? purposeStory(one.notice, `“${one.name}”`).replace(/\.$/, "")
    : alike
      ? `WhatsApp ${verb} ${data.length} templates to ${label(to)}`
      : `WhatsApp ${verb} the type of ${data.length} of your templates`;
  return (
    <Box
      actions={
        <>
          {one ? (
            <Button size="sm" asChild>
              <Link href={`/settings/templates/${one.id}`}>See template</Link>
            </Button>
          ) : null}
          <GotIt ids={data.map((t) => t.id)} />
        </>
      }
    >
      <p className="text-sm font-semibold">{title}</p>
      {one || alike ? (
        <p className="text-[13px] text-muted-foreground">{purposeMeans({ kind, to }, !one)}</p>
      ) : null}
      {one ? null : <Names items={data} />}
    </Box>
  );
}

function Names({ items }: { items: TemplateNotice[] }) {
  const row = (t: TemplateNotice) => (
    <li key={t.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
      <Link
        href={`/settings/templates/${t.id}`}
        className="min-w-0 font-medium break-words underline-offset-2 hover:underline"
      >
        {t.name}
      </Link>
      <span className="text-muted-foreground">
        {label(t.notice.from)} → {label(t.notice.to)}
        {t.notice.at
          ? t.notice.kind === "planned"
            ? ` · changes ${dayAndTime(t.notice.at)}`
            : ` · changed ${day(t.notice.at)}`
          : ""}
      </span>
    </li>
  );
  // "Show 1 more" would take the room of the one it hides.
  const shown = items.length > SHOWN + 1 ? SHOWN : items.length;
  const rest = items.slice(shown);
  return (
    <>
      <ul className="mt-1 flex flex-col gap-1">{items.slice(0, shown).map(row)}</ul>
      {rest.length ? (
        <details className="group text-[13px]">
          <summary className="w-fit cursor-pointer font-medium text-primary underline-offset-2 hover:underline group-open:hidden">
            Show {rest.length} more
          </summary>
          <ul className="flex flex-col gap-1">{rest.map(row)}</ul>
        </details>
      ) : null}
    </>
  );
}

/** On the template itself: what happened, what it means, and what they can do. */
export function PurposeNotice({ id, notice, canManage }: { id: string; notice: Notice; canManage: boolean }) {
  return (
    <Box actions={canManage ? <GotIt ids={[id]} /> : null}>
      <p className="text-sm font-semibold">{purposeStory(notice).replace(/\.$/, "")}</p>
      <p className="text-[13px] text-muted-foreground">{purposeMeans(notice)}</p>
      {notice.to === "marketing" && canManage ? (
        <p className="text-[13px] text-muted-foreground">
          Need it as Utility? Duplicate it, take out anything that sounds like an offer or an invitation,
          choose Utility and send the copy. If you think WhatsApp got it wrong, you can ask for a review
          within 60 days in{" "}
          <a
            href="https://business.facebook.com/wa/manage/message-templates/"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            WhatsApp Manager
          </a>
          .
        </p>
      ) : null}
    </Box>
  );
}

/** In the list: the type, and that the channel changed it (or will). */
export function PurposeLabel({ template }: { template: Template }) {
  const n = template.purposeNotice;
  if (n && !n.seen)
    return (
      <Tag tone="warning" size="sm" className="shrink-0">
        {n.kind === "moved"
          ? `Changed to ${label(n.to)}`
          : `${n.to === "login" ? "Stops" : label(n.to)}${n.at ? ` from ${day(n.at)}` : " soon"}`}
      </Tag>
    );
  return (
    <span className="shrink-0 text-xs text-muted-foreground">
      {label(template.purpose)}
      {n?.kind === "moved" ? ` · was ${label(n.from)}` : null}
    </span>
  );
}

/** A message on screen the moment it happens, for the people who manage templates. */
export async function tellTemplateMoved(qc: QueryClient, id: string) {
  // Broadcasts say it too, and count who they reach by the type.
  void qc.invalidateQueries({ queryKey: ["broadcasts"] });
  const notices = await qc.fetchQuery({ ...templateNoticesQuery, staleTime: 0 }).catch(() => []);
  const t = notices.find((x) => x.id === id);
  if (!t) return;
  const { kind, to, at } = t.notice;
  const title =
    kind === "moved"
      ? `“${t.name}” is now ${label(to)}`
      : to === "login"
        ? `“${t.name}” will stop working`
        : `“${t.name}” will become ${label(to)}`;
  notify.info(title, {
    description:
      kind === "moved"
        ? "WhatsApp changed its type."
        : `WhatsApp said so${at ? `, for ${dayAndTime(at)}` : ""}.`,
    action: {
      label: "See it",
      onClick: () => {
        window.location.href = `/settings/templates/${t.id}`;
      },
    },
  });
}
