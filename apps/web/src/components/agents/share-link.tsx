"use client";

import { Icon } from "@relay/ui/components/icon";
import { Modal } from "@relay/ui/components/modal";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { errorText } from "@/lib/api";
import { useTryLink } from "./queries";

/*
 * "Try it on your phone": a code to scan and a link to send, so the owner can chat with the agent where
 * their customers will, and show it to a partner. Anyone with the link can use it for a week.
 */

const day = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });

export function ShareLinkButton({
  agent,
  businessName,
  className,
}: {
  agent: { id: string; name: string };
  businessName: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className={className} onClick={() => setOpen(true)}>
        <Icon name="phone" size="sm" />
        Try it on your phone
      </Button>
      {open ? (
        <ShareLinkDialog agent={agent} businessName={businessName} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function ShareLinkDialog({
  agent,
  businessName,
  onClose,
}: {
  agent: { id: string; name: string };
  businessName: string;
  onClose: () => void;
}) {
  // Once it's switched off, it stays off until someone asks for a new one.
  const [off, setOff] = useState(false);
  const { link, renew, off: turnOff } = useTryLink(agent.id, !off);
  const found = off ? null : link.data?.link;
  // After the "#": browsers never send that part to a server, so the secret stays out of every log.
  const url = found ? `${window.location.origin}/try#${found.secret}` : "";
  const message = `Try ${agent.name}, the AI agent for ${businessName}: ${url}`;

  const copy = () =>
    navigator.clipboard.writeText(url).then(
      () => notify.success("Link copied"),
      () => notify.error("Couldn't copy", { description: "Select the link and copy it yourself." }),
    );

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Try ${agent.name} on your phone`}
      description="Scan the code with your camera, or send the link to someone. No app or account needed."
      size="sm"
    >
      <div className="flex flex-col gap-4 px-6 pb-6">
        {off ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-8 text-center">
            <p className="text-sm text-muted-foreground">The link is off. It no longer works for anyone.</p>
            <Button
              disabled={renew.isPending}
              onClick={() =>
                renew.mutate(undefined, {
                  onSuccess: () => setOff(false),
                  onError: (err) => notify.error("No new link", { description: errorText(err) }),
                })
              }
            >
              {renew.isPending ? "Making it…" : "Make a new link"}
            </Button>
          </div>
        ) : link.isError ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <p className="text-sm text-destructive">{errorText(link.error)}</p>
            <Button variant="outline" onClick={() => link.refetch()}>
              Try again
            </Button>
          </div>
        ) : !found ? (
          <>
            <Skeleton className="mx-auto size-56" />
            <Skeleton className="h-9 w-full" />
          </>
        ) : (
          <>
            {/* Always dark on white, whatever the theme: phones can't read it the other way round. */}
            <div className="mx-auto rounded-lg border bg-white p-4">
              <QRCodeSVG
                value={url}
                size={208}
                level="M"
                bgColor="#ffffff"
                fgColor="#111111"
                title={`Code that opens a test chat with ${agent.name}`}
              />
            </div>
            <div className="flex gap-2">
              <TextInput aria-label="Link" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" onClick={copy}>
                <Icon name="copy" size="sm" />
                Copy
              </Button>
            </div>
            <Button asChild>
              <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">
                <Icon name="whatsapp" size="sm" />
                Send on WhatsApp
              </a>
            </Button>
            <p className="text-[13px] text-pretty text-muted-foreground">
              Works until {day.format(new Date(found.expiresAt))} for anyone who has it. They only see answers
              a customer would get, never your chats or contacts.
              {found.turns
                ? ` ${found.turns} ${found.turns === 1 ? "question" : "questions"} asked so far.`
                : ""}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="self-start text-muted-foreground"
              disabled={turnOff.isPending}
              onClick={() =>
                turnOff.mutate(undefined, {
                  onSuccess: () => setOff(true),
                  onError: (err) => notify.error("Still on", { description: errorText(err) }),
                })
              }
            >
              Turn off this link
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
