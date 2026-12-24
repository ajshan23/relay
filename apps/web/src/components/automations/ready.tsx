"use client";

import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Icon, IconButton } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { SelectField } from "@relay/ui/components/select-field";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useBranch } from "@/components/shell/branch-context";
import { ApiError, errorText } from "@/lib/api";
import { type ReadyItem, useCreateAutomation, usePublishById, useReady } from "./queries";

/*
 * At the top of Automations: the ready-made ones worth having, already filled in with the business's
 * own name and services, so one tap is enough. Each shows the message customers would get. Gone when
 * all are on, or when someone closes it (in this browser).
 */

/** Options shown in a preview; the rest are counted. */
const SHOWN = 4;

export function ReadyMade() {
  const { branch } = useBranch();
  const { data } = useReady();
  const [closed, close] = useClosed(branch.id);
  const [number, setNumber] = useState("");
  const numbers = data?.numbers ?? [];
  // The ones that are on are in the list below.
  const items = (data?.items ?? []).filter((i) => i.state !== "on");
  const channel = numbers.some((n) => n.id === number) ? number : (numbers[0]?.id ?? "");
  if (closed !== false || !channel || !items.length) return null;
  return (
    <Section
      title="Ready for your business"
      description="Filled in with your own details. Nothing is sent until you switch one on."
      actions={
        <span className="flex items-center gap-2">
          {numbers.length > 1 ? (
            <SelectField
              aria-label="WhatsApp number"
              value={channel}
              onValueChange={setNumber}
              options={numbers.map((n) => ({ value: n.id, label: n.displayName }))}
            />
          ) : null}
          <IconButton icon="close" label="Hide these" variant="ghost" onClick={close} />
        </span>
      }
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(16rem,100%),1fr))] gap-4">
        {items.map((item) => (
          <ReadyCard key={item.id} item={item} channel={channel} />
        ))}
      </div>
    </Section>
  );
}

function ReadyCard({ item, channel }: { item: ReadyItem; channel: string }) {
  return (
    <Panel className="flex flex-col gap-3">
      <div>
        <p className="font-medium">{item.name}</p>
        <p className="text-[13px] text-muted-foreground">{item.description}</p>
      </div>
      {item.preview ? (
        <figure className="rounded-lg bg-muted/60 p-3 text-[13px]">
          <figcaption className="sr-only">The message customers get</figcaption>
          <p className="w-fit max-w-full rounded-lg rounded-tl-none bg-card px-3 py-2 break-words shadow-soft">
            {item.preview.text}
          </p>
          {item.preview.options.length ? (
            <ul className="mt-1.5 flex flex-wrap gap-1.5">
              {item.preview.options.slice(0, SHOWN).map((o) => (
                <li key={o} className="rounded-full border bg-card px-2.5 py-1 text-xs">
                  {o}
                </li>
              ))}
              {item.preview.options.length > SHOWN ? (
                <li className="px-1 py-1 text-xs text-muted-foreground">
                  {item.preview.options.length - SHOWN} more
                </li>
              ) : null}
            </ul>
          ) : null}
        </figure>
      ) : null}
      <p className="text-[13px] text-muted-foreground">{item.afterwards}</p>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {item.id === "booking_reminders" ? (
          <ReminderAction state={item.state} />
        ) : (
          <SwitchOn item={item} channel={channel} />
        )}
      </div>
    </Panel>
  );
}

function SwitchOn({ item, channel }: { item: ReadyItem; channel: string }) {
  const create = useCreateAutomation();
  const publish = usePublishById();
  const router = useRouter();
  const [confirm, dialog] = useConfirm();
  const [busy, setBusy] = useState<"on" | "edit" | null>(null);

  const make = async () =>
    (
      await create.mutateAsync({
        name: item.name,
        channelAccountId: channel,
        starterId: item.id,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
    ).automation.id;

  async function switchOn() {
    setBusy("on");
    let id: string | null = null;
    try {
      id = await make();
      try {
        await publish.mutateAsync({ id });
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== "has_warnings") throw err;
        // WhatsApp's 24 hours are already said on the card.
        const issues = ((err.body as { issues?: { code: string; message: string }[] }).issues ?? []).filter(
          (i) => i.code !== "WINDOW",
        );
        const ok =
          !issues.length ||
          (await confirm({
            title: "Switch it on anyway?",
            description: issues.map((i) => i.message).join(" "),
            confirmLabel: "Switch on",
          }));
        if (!ok) {
          notify.info("Kept as a draft", { description: "It's in the list, and nothing is sent." });
          return;
        }
        await publish.mutateAsync({ id, acknowledgeWarnings: true });
      }
      notify.success(`“${item.name}” is on`);
    } catch (err) {
      notify.error("Not switched on", {
        description: `${errorText(err)}${id ? " It's saved as a draft." : ""}`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function edit() {
    setBusy("edit");
    try {
      router.push(`/automations/${await make()}`);
    } catch (err) {
      notify.error("Not opened", { description: errorText(err) });
      setBusy(null);
    }
  }

  // Making it a draft is the first half of switching on: keep the button (and its question) until it is done.
  if (item.state !== "off" && !busy)
    return item.automationId ? (
      <Button asChild size="sm" variant="outline">
        <Link href={`/automations/${item.automationId}`}>
          {item.state === "paused" ? "Open (paused)" : "Finish and switch on"}
        </Link>
      </Button>
    ) : null;
  return (
    <>
      <Button size="sm" disabled={!!busy} onClick={switchOn}>
        {busy === "on" ? "Switching on…" : "Switch on"}
      </Button>
      <Button size="sm" variant="ghost" disabled={!!busy} onClick={edit}>
        Change it first
      </Button>
      {dialog}
    </>
  );
}

/** Reminders are a booking setting: the one thing still missing. */
function ReminderAction({ state }: { state: ReadyItem["state"] }) {
  const settings = "/agents?view=booking-settings";
  if (state === "waiting")
    return (
      <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
        <Icon name="clock" size="sm" /> WhatsApp is checking the reminder message
      </span>
    );
  const next: Partial<Record<ReadyItem["state"], [label: string, href: string]>> = {
    off: ["Switch on in settings", settings],
    bookings_off: ["Set up bookings", settings],
    choose_template: ["Choose the approved message", settings],
    needs_template: ["Prepare the message", "/settings/templates/new?from=booking_reminder"],
  };
  const [label, href] = next[state] ?? ["Open", settings];
  return (
    <>
      <Button asChild size="sm">
        <Link href={href}>{label}</Link>
      </Button>
      {state === "needs_template" ? (
        <span className="text-xs text-muted-foreground">
          WhatsApp approves it once, for reminders sent more than a day after someone last wrote.
        </span>
      ) : null}
    </>
  );
}

/** Whether these were closed in this browser, per branch (undefined until it has been looked up). */
function useClosed(branchId: string) {
  const key = `relay.ready-made.${branchId}`;
  const [closed, setClosed] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    try {
      setClosed(localStorage.getItem(key) === "closed");
    } catch {
      setClosed(false);
    }
  }, [key]);
  const close = () => {
    setClosed(true);
    try {
      localStorage.setItem(key, "closed");
    } catch {
      // Blocked storage: closed for this visit.
    }
  };
  return [closed, close] as const;
}
