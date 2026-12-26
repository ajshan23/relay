"use client";

import { Icon } from "@relay/ui/components/icon";
import { TextInput } from "@relay/ui/components/text-input";
import { Button } from "@relay/ui/ui/button";
import type { ReactNode } from "react";

/* Name and value rows of a request (query, headers, form fields), for the AI agent's tools and "Call an API". */

export type Pair = { key: string; value: string };

export function PairRows({
  label,
  hint,
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  max,
  stacked,
  renderValue,
}: {
  label: string;
  hint?: string;
  rows: Pair[];
  onChange: (rows: Pair[]) => void;
  keyPlaceholder: string;
  valuePlaceholder: string;
  max?: number;
  /** The value under the name, for narrow panels. */
  stacked?: boolean;
  /** Another control for the value, such as one with an "Insert detail" menu. */
  renderValue?: (value: string, onChange: (v: string) => void, label: string) => ReactNode;
}) {
  const set = (i: number, patch: Partial<Pair>) =>
    onChange(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      {rows.map((r, i) => {
        const valueLabel = `${label} value${r.key ? ` for ${r.key}` : ""}`;
        const value = renderValue ? (
          renderValue(r.value, (v) => set(i, { value: v }), valueLabel)
        ) : (
          <TextInput
            aria-label={valueLabel}
            className="min-w-0 flex-1 font-mono text-[13px]"
            placeholder={valuePlaceholder}
            value={r.value}
            onChange={(e) => set(i, { value: e.target.value })}
          />
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and are edited in place
          <div key={i} className={stacked ? "flex flex-col gap-1.5 rounded-md border p-2" : "contents"}>
            <div className="flex items-center gap-2">
              <TextInput
                aria-label={`${label} name`}
                className={stacked ? "min-w-0 flex-1 font-mono text-[13px]" : "w-40 font-mono text-[13px]"}
                placeholder={keyPlaceholder}
                value={r.key}
                onChange={(e) => set(i, { key: e.target.value })}
              />
              {stacked ? null : value}
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${r.key || "this row"}`}
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                <Icon name="close" size="sm" />
              </Button>
            </div>
            {stacked ? value : null}
          </div>
        );
      })}
      {max !== undefined && rows.length >= max ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="-ml-2 self-start"
          onClick={() => onChange([...rows, { key: "", value: "" }])}
        >
          <Icon name="add" size="sm" /> Add
        </Button>
      )}
      {hint ? <p className="text-[13px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
