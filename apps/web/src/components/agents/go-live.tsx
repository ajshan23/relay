"use client";

import { hoursInShort } from "@relay/core/learn";
import { SwitchRow } from "@relay/ui/components/choice";
import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Progress } from "@relay/ui/ui/progress";
import { RadioGroup, RadioGroupItem } from "@relay/ui/ui/radio-group";
import { ToggleGroup, ToggleGroupItem } from "@relay/ui/ui/toggle-group";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { useBranch } from "@/components/shell/branch-context";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";
import { errorText } from "./agents-page";
import { useGoLive } from "./go-live-dialog";
import { type Agent, type AgentsOverview, useAgentActions } from "./queries";

/** Go live: the on/off switch, which chats the agent takes, its hours, and this month's credits. */

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function GoLiveView({ agent, overview }: { agent: Agent; overview: AgentsOverview }) {
  const { update, remove } = useAgentActions();
  const testFirst = useSearchParams().get("test") === "1";
  const goLive = useGoLive(agent, overview, { testFirst: testFirst && overview.canManage });
  const testing = agent.status === "testing";
  // The address asked once: a reload after "Stop testing" must not start the test again.
  useEffect(() => {
    if (testFirst) window.history.replaceState(null, "", "/agents?view=go-live");
  }, [testFirst]);
  const [confirm, confirmDialog] = useConfirm();
  const branchId = useBranch().branch.id;
  // Only one live agent per branch answers chats nobody picked up.
  const unclaimedBy = overview.agents.find(
    (a) => a.id !== agent.id && a.answerUnclaimed && a.status === "live",
  );
  const timezone = useMe().me?.branches.find((b) => b.id === branchId)?.timezone || "UTC";
  const canManage = overview.canManage;
  const live = agent.status === "live";
  const checks = [
    {
      done: !!(agent.instructions.trim() || agent.role.trim()),
      label: "Its job is written",
      href: "/agents?view=teach",
    },
    {
      done: overview.knowledge.ready > 0,
      label: overview.knowledge.ready
        ? `It knows ${overview.knowledge.ready} thing${overview.knowledge.ready === 1 ? "" : "s"}`
        : "It has some knowledge",
      href: "/agents?view=questions-and-answers",
    },
    { done: !!agent.triedAt, label: "You tried it out", href: "/agents?view=try" },
    { done: overview.aiReady, label: "AI is switched on for this server", href: null },
  ];
  const ready = checks[0]?.done && overview.aiReady;

  const save = (patch: Parameters<typeof update.mutate>[0], ok: string) =>
    update.mutate(patch, {
      onSuccess: () => notify.success(ok),
      onError: (err) => notify.error("Not saved", { description: errorText(err) }),
    });

  const hours = agent.hours ?? { timezone, days: [1, 2, 3, 4, 5, 6], from: "09:00", to: "18:00" };
  const { credits } = overview;
  const usedPct = credits.allowance ? Math.min(100, Math.round((credits.used / credits.allowance) * 100)) : 0;

  return (
    <div className="flex flex-col gap-8">
      <Panel className={cn("flex flex-wrap items-center gap-4", live && "border-good bg-good-soft")}>
        <span
          className={cn(
            "flex size-10 items-center justify-center rounded-full",
            live ? "bg-good text-background" : "bg-muted text-muted-foreground",
          )}
        >
          <Icon name={live ? "play" : "pause"} />
        </span>
        <div className="flex min-w-0 flex-1 basis-56 flex-col">
          <span className="font-medium">
            {live
              ? `${agent.name} is live`
              : testing
                ? `${agent.name} is being tested`
                : `${agent.name} isn't answering customers`}
          </span>
          <span className="text-[13px] text-muted-foreground">
            {live
              ? agent.afterHours
                ? `She answers only when you're closed. You're open ${hoursInShort(overview.opening.hours)}.`
                : agent.answerUnclaimed
                  ? "It answers chats no automation picked up, and chats your automations hand to it."
                  : "It answers chats your automations hand to it."
              : testing
                ? "She answers only the people testing her on WhatsApp. Customers get no answers from her."
                : "Test her on your WhatsApp number first, or put her live when you're happy."}
          </span>
        </div>
        {canManage && !live ? (
          <Button variant="outline" disabled={!ready} onClick={goLive.test}>
            <Icon name="whatsapp" size="sm" />
            {testing ? "Show the code" : "Test on WhatsApp"}
          </Button>
        ) : null}
        {canManage ? (
          <Button
            variant={live ? "outline" : "default"}
            disabled={goLive.busy || (!live && !ready)}
            onClick={() => (live ? goLive.pause() : goLive.ask())}
          >
            {live ? "Pause" : "Go live"}
          </Button>
        ) : null}
      </Panel>

      {live && !agent.answerUnclaimed ? (
        <Panel className="flex flex-wrap items-center gap-3 border-warning bg-warning-soft">
          <Icon name="warning" className="text-warning" />
          <p className="min-w-0 flex-1 text-[13px]">
            <span className="font-medium">{agent.name} doesn't answer new chats.</span> On WhatsApp and
            website chat, she only takes chats an automation hands to her. Email inboxes have their own
            setting in Settings → Channels.
          </p>
          {canManage && !unclaimedBy ? (
            <Button
              size="sm"
              variant="outline"
              disabled={update.isPending}
              onClick={() =>
                save({ id: agent.id, answerUnclaimed: true }, `${agent.name} answers new chats now`)
              }
            >
              Answer new chats
            </Button>
          ) : null}
        </Panel>
      ) : null}

      <Section title="Before going live">
        <Panel padding="none">
          <ul className="divide-y">
            {checks.map((c) => (
              <li key={c.label} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <Icon
                  name={c.done ? "success" : "pending"}
                  size="sm"
                  className={c.done ? "text-good" : "text-muted-foreground"}
                />
                <span className={cn("flex-1", !c.done && "text-muted-foreground")}>{c.label}</span>
                {!c.done && c.href ? (
                  <Link href={c.href} className="text-[13px] font-medium text-primary hover:underline">
                    Do it
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      </Section>

      <Section title="Which chats it answers">
        <Panel className="flex flex-col divide-y py-1">
          <SwitchRow
            label="Answer chats nobody picked up"
            description={
              unclaimedBy && !agent.answerUnclaimed
                ? `${unclaimedBy.name} answers these chats now. Only one live agent in a branch can; turn it off for ${unclaimedBy.name} first.`
                : "A new message that no automation starts on, in a chat nobody is assigned to. It won't take back a chat it handed over or your team stepped into that day."
            }
            checked={agent.answerUnclaimed}
            disabled={!canManage || update.isPending || (!!unclaimedBy && !agent.answerUnclaimed)}
            onCheckedChange={(v) =>
              save(
                { id: agent.id, answerUnclaimed: v },
                v ? "It will answer unclaimed chats" : "It won't answer unclaimed chats",
              )
            }
          />
          <div className="py-2.5 text-[13px] text-muted-foreground">
            To have {agent.name} answer on a particular number, add an automation on that number that starts
            on any message and uses the <span className="font-medium text-foreground">Hand to AI agent</span>{" "}
            step with {agent.name}.{" "}
            <Link href="/automations" className="font-medium text-primary hover:underline">
              Open automations
            </Link>
          </div>
        </Panel>
      </Section>

      <Section
        title="Hours"
        description="Outside these times it doesn't take new chats, whether nobody picked them up or an automation hands them over. They stay with your team."
      >
        <Panel className="flex flex-col gap-4">
          <RadioGroup
            value={agent.afterHours ? "closed" : agent.hours ? "hours" : "any"}
            disabled={!canManage || update.isPending}
            aria-label="When it answers"
            onValueChange={(v) =>
              save(
                { id: agent.id, afterHours: v === "closed", hours: v === "hours" ? hours : null },
                v === "closed"
                  ? "Answers when you're closed"
                  : v === "hours"
                    ? "Hours on"
                    : "Answers any time",
              )
            }
          >
            {(
              [
                ["any", "Any time", null],
                ["hours", "Only during these hours", null],
                [
                  "closed",
                  "Only when we're closed",
                  <>
                    You're open {hoursInShort(overview.opening.hours)}, and closed on the days you've marked.{" "}
                    <Link
                      href="/agents?view=booking-settings"
                      className="font-medium text-primary hover:underline"
                    >
                      Change opening hours
                    </Link>
                  </>,
                ],
              ] as const
            ).map(([value, label, note]) => (
              <div key={value} className="flex items-start gap-3">
                <RadioGroupItem id={`when-${value}`} value={value} className="mt-0.5" />
                <div className="flex flex-col gap-0.5">
                  <label htmlFor={`when-${value}`} className="text-sm font-medium">
                    {label}
                  </label>
                  {note ? <p className="text-[13px] text-muted-foreground">{note}</p> : null}
                </div>
              </div>
            ))}
          </RadioGroup>
          {agent.hours && !agent.afterHours ? (
            <div className="flex flex-col gap-4">
              <ToggleGroup
                type="multiple"
                variant="outline"
                aria-label="Days"
                value={agent.hours.days.map(String)}
                disabled={!canManage}
                onValueChange={(v) =>
                  v.length &&
                  save({ id: agent.id, hours: { ...hours, days: v.map(Number).sort() } }, "Days saved")
                }
                className="flex-wrap justify-start"
              >
                {days.map((d, i) => (
                  <ToggleGroupItem key={d} value={String(i)} className="px-3">
                    {d}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <div className="flex flex-wrap items-end gap-3">
                <Field label="From">
                  <TextInput
                    type="time"
                    defaultValue={hours.from}
                    disabled={!canManage}
                    onBlur={(e) =>
                      e.target.value &&
                      e.target.value !== hours.from &&
                      save({ id: agent.id, hours: { ...hours, from: e.target.value } }, "Hours saved")
                    }
                  />
                </Field>
                <Field label="To">
                  <TextInput
                    type="time"
                    defaultValue={hours.to}
                    disabled={!canManage}
                    onBlur={(e) =>
                      e.target.value &&
                      e.target.value !== hours.to &&
                      save({ id: agent.id, hours: { ...hours, to: e.target.value } }, "Hours saved")
                    }
                  />
                </Field>
                <span className="pb-2 text-[13px] text-muted-foreground">{hours.timezone}</span>
              </div>
            </div>
          ) : null}
        </Panel>
      </Section>

      <Section
        title="AI credits this month"
        description="One credit per customer message your agent answers. Tests in Try are free."
      >
        <Panel className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between text-sm">
            <span>
              <span className="text-lg font-semibold">{credits.used.toLocaleString()}</span>{" "}
              <span className="text-muted-foreground">of {credits.allowance.toLocaleString()} used</span>
            </span>
            <span className="text-[13px] text-muted-foreground">{credits.left.toLocaleString()} left</span>
          </div>
          <Progress value={usedPct} aria-label="Credits used" />
          {credits.left === 0 ? (
            <p className="text-[13px] text-warning">
              Credits are used up: chats go to your team until next month.
            </p>
          ) : null}
        </Panel>
      </Section>

      {canManage ? (
        <Section title="Delete this agent">
          <Panel className="flex flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
              Its teaching and tools go. Knowledge, the catalogue and bookings stay: they belong to the
              branch. Automations that hand chats to {agent.name} leave them with your team instead.
            </p>
            <Button
              variant="outline"
              className="text-destructive"
              disabled={remove.isPending}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Delete ${agent.name}?`,
                    description: `${agent.name} stops answering straight away and can't be brought back.`,
                    confirmLabel: "Delete",
                    tone: "danger",
                  })
                )
                  remove.mutate(agent.id, {
                    onSuccess: () => notify.success(`${agent.name} is deleted`),
                    onError: (err) => notify.error("Not deleted", { description: errorText(err) }),
                  });
              }}
            >
              <Icon name="delete" size="sm" /> Delete agent
            </Button>
          </Panel>
        </Section>
      ) : null}
      {confirmDialog}
      {goLive.dialog}
    </div>
  );
}
