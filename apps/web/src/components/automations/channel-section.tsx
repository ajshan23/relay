"use client";

import type { Issue } from "@relay/core/automations";
import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { SelectField } from "@relay/ui/components/select-field";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useBranch } from "@/components/shell/branch-context";
import { ApiError } from "@/lib/api";
import type { AutomationSummary, BranchNumber, SaveBody } from "./queries";

const label = (n: BranchNumber) => `${n.displayName}${n.displayPhone ? ` · ${n.displayPhone}` : ""}`;

const trouble: Record<string, string> = {
  error: "Needs reconnecting",
  setting_up: "Still being set up",
};

const issuesOf = (err: ApiError) => (err.body as { issues?: Issue[] } | null)?.issues ?? [];

/**
 * The channel an automation runs on, and moving it to another one. A draft or paused automation just
 * moves; a live one moves at once, so it asks first and shows what the server found on the new channel
 * (a template that isn't there stops the move, an overlap with another automation only warns).
 */
export function ChannelSection({
  automation,
  numbers,
  readOnly,
  canPublish,
  saveDetails,
}: {
  automation: AutomationSummary;
  /** Undefined while loading. */
  numbers: BranchNumber[] | undefined;
  readOnly: boolean;
  canPublish: boolean;
  saveDetails: (body: Omit<SaveBody, "revision">) => Promise<unknown>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [found, setFound] = useState<{ issues: Issue[]; blocked: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();
  const { branch } = useBranch();

  const live = automation.status === "live";
  const locked = readOnly || (live && !canPublish);
  const current = numbers?.find((n) => n.id === automation.channelAccountId);
  const value = picked ?? automation.channelAccountId ?? "";
  const next = numbers?.find((n) => n.id === value);
  const changed = !!next && next.id !== automation.channelAccountId;
  const from = current?.displayName ?? "The old channel";

  const close = () => {
    setAsking(false);
    setFound(null);
  };

  const move = async (acknowledgeWarnings: boolean) => {
    if (!next || saving) return;
    setSaving(true);
    try {
      await saveDetails({
        channelAccountId: next.id,
        ...(acknowledgeWarnings ? { acknowledgeWarnings } : {}),
      });
      // The list, this automation, and its templates and test chats (all per channel).
      await qc.invalidateQueries({ queryKey: ["automations", branch.id] });
      setPicked(null);
      close();
      notify.success(live ? `It now runs on ${next.displayName}` : `Moved to ${next.displayName}`, {
        description: live ? "Chats already in it finish where they are." : undefined,
      });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "has_errors" || err.code === "has_warnings"))
        setFound({ issues: issuesOf(err), blocked: err.code === "has_errors" });
      else
        notify.error("Channel not changed", {
          description: err instanceof ApiError ? err.message : "Check your connection.",
        });
    } finally {
      setSaving(false);
    }
  };

  const problem = changed ? trouble[next.status] : current ? trouble[current.status] : undefined;
  const gone = !!numbers && !!automation.channelAccountId && !current;

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">Channel</h2>
        <p className="text-sm text-muted-foreground">
          It starts from this WhatsApp number and every step sends from it.
        </p>
      </div>
      <fieldset disabled={locked} className="flex flex-col gap-4">
        <Field
          label="WhatsApp number"
          hint={
            !readOnly && locked
              ? "It's live. Ask someone who can publish automations to move it."
              : "For two numbers, make two automations."
          }
        >
          <SelectField
            disabled={locked || !numbers}
            value={value}
            onValueChange={setPicked}
            placeholder={numbers ? "Pick a number" : "Loading…"}
            options={(numbers ?? []).map((n) => ({
              value: n.id,
              label: label(n),
              description: trouble[n.status],
            }))}
          />
        </Field>
        {problem || (gone && !changed) ? (
          <p className="flex gap-2 text-sm">
            <Icon name="warning" size="sm" className="mt-0.5 text-warning" />
            {problem
              ? `${(changed ? next : current)?.displayName}: ${problem.toLowerCase()}. The automation can't run there until that's fixed in Settings → Channels.`
              : "The number it was on is disconnected, so it can't run. Pick another one."}
          </p>
        ) : null}
        <Button
          className="self-start"
          disabled={!changed || saving}
          onClick={() => (live ? setAsking(true) : void move(false))}
        >
          {saving && !asking ? "Changing…" : "Change channel"}
        </Button>
      </fieldset>

      <Modal
        open={asking && changed}
        onOpenChange={(o) => !o && !saving && close()}
        title={
          found?.blocked
            ? `It can't run on ${next?.displayName} yet`
            : `Move “${automation.name}” to ${next?.displayName}?`
        }
        description={
          found?.blocked
            ? "Nothing was changed. These don't work on that number:"
            : "It's live, so the move happens right away."
        }
        size="md"
        footer={
          <ModalActions>
            <Button variant="outline" disabled={saving} onClick={close}>
              {found?.blocked ? "Close" : "Cancel"}
            </Button>
            {found?.blocked ? null : (
              <Button disabled={saving} onClick={() => void move(!!found)}>
                {saving ? "Moving…" : found ? "Move anyway" : "Move it"}
              </Button>
            )}
          </ModalActions>
        }
      >
        <div className="flex flex-col gap-4">
          {found?.blocked ? null : (
            <ul className="flex list-disc flex-col gap-1.5 pl-5">
              <li>From now on it starts for chats on {next?.displayName}.</li>
              <li>{from} no longer starts it.</li>
              <li>Chats already in it finish on the number they are on.</li>
            </ul>
          )}
          {found?.issues.length ? (
            <ul className="flex flex-col gap-2">
              {found.issues.map((i) => (
                <li key={`${i.code}-${i.nodeId}-${i.message}`} className="flex gap-2">
                  <Icon
                    name={found.blocked ? "alert" : "warning"}
                    size="sm"
                    className={found.blocked ? "mt-0.5 text-destructive" : "mt-0.5 text-warning"}
                  />
                  {i.message}
                </li>
              ))}
            </ul>
          ) : null}
          {found?.blocked ? (
            <p className="text-muted-foreground">
              To move it anyway: pause it, change the channel, fix these steps in the editor, publish, then
              resume.
            </p>
          ) : null}
        </div>
      </Modal>
    </section>
  );
}
