"use client";

import { apiCallLimits, pickNameFor, readAnswerPart } from "@relay/core/automations";
import { CheckboxRow } from "@relay/ui/components/choice";
import { Icon } from "@relay/ui/components/icon";
import { TextInput } from "@relay/ui/components/text-input";
import { Button } from "@relay/ui/ui/button";

/*
 * Choosing which parts of some data to keep, by name: ticked from a real example, or typed. For the
 * answer of "Call an API" and for what arrives on a webhook.
 */

export type SavedPart = { name: string; path: string };
type Change = (pick: SavedPart[]) => void;

export const cleanName = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]/g, "_");

/** Every value in the example, with a tick for the ones to keep. */
export function TickParts({
  data,
  paths,
  pick,
  onChange,
}: {
  data: unknown;
  paths: string[];
  pick: SavedPart[];
  onChange: Change;
}) {
  const full = pick.length >= apiCallLimits.picks;
  const toggle = (path: string, on: boolean) =>
    onChange(
      on
        ? [...pick, { path, name: pickNameFor(path, new Set(pick.map((p) => p.name))) }]
        : pick.filter((p) => p.path !== path),
    );
  return (
    <>
      <span className="text-[13px] font-medium">Tick what later steps need</span>
      <div className="flex max-h-72 flex-col overflow-y-auto">
        {paths.map((p) => {
          const on = pick.some((x) => x.path === p);
          return (
            <CheckboxRow
              key={p}
              className="py-1.5"
              label={
                <span className="font-mono text-[13px] break-all">{p === "$" ? "The whole answer" : p}</span>
              }
              description={
                <span className="line-clamp-2 break-all">{String(readAnswerPart(data, p) ?? "empty")}</span>
              }
              checked={on}
              disabled={!on && full}
              onCheckedChange={(v) => toggle(p, v)}
            />
          );
        })}
      </div>
    </>
  );
}

/** What is kept so far: its name can be changed, and parts added by hand. */
export function SavedParts({
  label,
  empty,
  pick,
  onChange,
}: {
  label: string;
  empty: string;
  pick: SavedPart[];
  onChange: Change;
}) {
  const set = (i: number, patch: Partial<SavedPart>) =>
    onChange(pick.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      {pick.length ? (
        pick.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and are edited in place
          <div key={i} className="flex flex-col gap-1.5 rounded-md border p-2">
            <div className="flex items-center gap-2">
              <TextInput
                aria-label="Name to save it as"
                className="min-w-0 flex-1 font-mono text-[13px]"
                placeholder="status"
                maxLength={40}
                value={p.name}
                onChange={(e) => set(i, { name: cleanName(e.target.value) })}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Don't save ${p.name || "this"}`}
                onClick={() => onChange(pick.filter((_, j) => j !== i))}
              >
                <Icon name="close" size="sm" />
              </Button>
            </div>
            <TextInput
              aria-label={`Where ${p.name || "it"} is in the data`}
              className="font-mono text-[13px]"
              placeholder="order.status"
              value={p.path}
              onChange={(e) => set(i, { path: e.target.value })}
            />
          </div>
        ))
      ) : (
        <p className="text-[13px] text-muted-foreground">{empty}</p>
      )}
      {pick.length < apiCallLimits.picks ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="-ml-2 self-start"
          onClick={() => onChange([...pick, { name: "", path: "" }])}
        >
          <Icon name="add" size="sm" /> Add by hand
        </Button>
      ) : null}
    </div>
  );
}
