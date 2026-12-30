"use client";

import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { SelectField } from "@relay/ui/components/select-field";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { type ReactNode, useEffect, useState } from "react";
import { errorText } from "@/lib/api";
import { type Agent, useAgentTesting } from "./queries";

/*
 * Testing the agent on the business's own WhatsApp number while customers still get no answers from
 * her: scan the code, send the message that's ready, and she answers that person only. The dialog
 * watches for it, so the moment it works shows on the screen too.
 */

export function TestOnWhatsApp({
  agent,
  onClose,
  onGoLive,
}: {
  agent: Agent;
  onClose: () => void;
  onGoLive: () => void;
}) {
  const { start, state, stop, remove } = useAgentTesting(agent.id, true);
  const [picked, setPicked] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the dialog opens
  useEffect(() => {
    start.mutate();
  }, []);

  const data = start.data ? (state.data ?? start.data) : null;
  const number = data?.numbers.find((n) => n.id === picked) ?? data?.numbers.find((n) => n.link) ?? null;
  const testers = data?.testers ?? [];
  // Once someone is testing, that is the news; the code is a click away for a second person.
  const [codeAgain, setCodeAgain] = useState(false);
  const showCode = !testers.length || codeAgain;

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Test ${agent.name} on WhatsApp`}
      description="She answers only the people who test. Customers get no answers from her yet."
      size="sm"
      mira={testers.length ? "happy" : "present"}
      footer={
        data ? (
          <ModalActions>
            <Button
              variant="outline"
              disabled={stop.isPending}
              onClick={() =>
                stop.mutate(undefined, {
                  onSuccess: () => {
                    notify.success("Test stopped", { description: `${agent.name} answers no one now.` });
                    onClose();
                  },
                  onError: (err) => notify.error("Not stopped", { description: errorText(err) }),
                })
              }
            >
              Stop testing
            </Button>
            <Button onClick={onGoLive}>
              <Icon name="play" />
              Let her answer customers
            </Button>
          </ModalActions>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4 px-6 pb-5">
        {data && testers.length ? (
          <ul
            className="flex flex-col divide-y rounded-lg border border-good bg-good-soft"
            aria-live="polite"
          >
            {testers.map((t) => (
              <li key={t.contactId} className="flex items-start gap-3 px-3 py-3 text-sm">
                <Icon name="success" className="mt-0.5 text-good" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium wrap-break-word">{t.name || "Someone"} is testing</span>
                  <span className="text-[13px] text-muted-foreground">
                    {t.answers > 1
                      ? `${agent.name} sent ${t.answers} messages. `
                      : `${agent.name} said hello. Ask her something on WhatsApp. `}
                    {t.conversationId ? (
                      <Link
                        href={`/conversations?view=all&c=${t.conversationId}`}
                        className="font-medium text-primary hover:underline"
                      >
                        See the chat
                      </Link>
                    ) : null}
                  </span>
                </div>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={`Stop answering ${t.name || "this person"}`}
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate(t.contactId, {
                      onError: (err) => notify.error("Not removed", { description: errorText(err) }),
                    })
                  }
                >
                  <Icon name="close" size="sm" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {start.isError ? (
          <Problem text={errorText(start.error)} noNumber={isNoNumber(start.error)}>
            <Button variant="outline" onClick={() => start.mutate()}>
              Try again
            </Button>
          </Problem>
        ) : !data ? (
          <Skeleton className="mx-auto size-56" />
        ) : !showCode ? (
          <Button variant="outline" size="sm" className="self-start" onClick={() => setCodeAgain(true)}>
            <Icon name="addUser" size="sm" />
            Add another tester
          </Button>
        ) : !number?.link ? (
          <Problem
            text="This number has no phone number saved, so there's nothing to scan. Reconnect it in Settings."
            noNumber
          />
        ) : (
          <>
            {data.numbers.length > 1 ? (
              <SelectField
                aria-label="Number to test on"
                value={number.id}
                onValueChange={setPicked}
                options={data.numbers.map((n) => ({
                  value: n.id,
                  label: n.phone ? `${n.name} (${n.phone})` : n.name,
                }))}
              />
            ) : null}
            {/* Always dark on white, whatever the theme: phones can't read it the other way round. */}
            <div className="mx-auto rounded-lg border bg-white p-4">
              <QRCodeSVG
                value={number.link}
                size={208}
                level="M"
                bgColor="#ffffff"
                fgColor="#111111"
                title="Code that opens WhatsApp with a message ready to send"
              />
            </div>
            <ol className="flex flex-col gap-1.5 text-sm">
              <Step n={1}>
                Scan this with your phone's camera.
                {number.onPhone ? " Use a different phone from the one this number is on." : ""}
              </Step>
              <Step n={2}>WhatsApp opens with a message ready. Press send.</Step>
              <Step n={3}>{agent.name} says hello. Ask her anything a customer would.</Step>
            </ol>
            <p className="text-[13px] text-muted-foreground">
              On this phone already?{" "}
              <a
                href={number.link}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-primary hover:underline"
              >
                Open WhatsApp
              </a>
            </p>
          </>
        )}
        {data?.automations.length ? (
          <p className="flex gap-2 text-[13px] text-muted-foreground">
            <Icon name="info" size="sm" className="mt-0.5" />
            <span>
              Your automation “{data.automations[0]?.name}” can answer before she does, exactly as it will for
              customers.
            </span>
          </p>
        ) : null}
        {data ? (
          <p className="text-[13px] text-muted-foreground">
            It's the real thing: answers use AI credits, and a booking she makes is a real booking.
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

const isNoNumber = (err: unknown) => (err as { code?: string } | null)?.code === "no_number";

function Problem({ text, noNumber, children }: { text: string; noNumber: boolean; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-8 text-center">
      <p className="text-sm text-pretty text-muted-foreground">{text}</p>
      {noNumber ? (
        <Button asChild>
          <Link href="/settings/channels">Connect WhatsApp</Link>
        </Button>
      ) : (
        children
      )}
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-medium text-primary"
      >
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}
