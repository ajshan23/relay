"use client";

import type { AutomationDefinition } from "@relay/core/automations";
import { Field, type FieldControlProps } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { TextInput } from "@relay/ui/components/text-input";
import { Button } from "@relay/ui/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@relay/ui/ui/dropdown-menu";
import { Textarea } from "@relay/ui/ui/textarea";
import { type RefObject, useRef } from "react";
import type { EditorOptions } from "./queries";
import { savedGroups, savedValues } from "./saved-values";

/** Puts a {{detail}} where the cursor is, and leaves the cursor after it. */
function insertAt(
  ref: RefObject<HTMLTextAreaElement | HTMLInputElement | null>,
  value: string,
  onChange: (v: string) => void,
  token: string,
) {
  const el = ref.current;
  const at = el?.selectionStart ?? value.length;
  onChange(`${value.slice(0, at)}${token}${value.slice(el?.selectionEnd ?? at)}`);
  requestAnimationFrame(() => {
    el?.focus();
    el?.setSelectionRange(at + token.length, at + token.length);
  });
}

/** The menu of everything saved so far: answers, worked-out values, contact. */
function InsertDetail({
  def,
  options,
  onInsert,
  compact,
  forApi,
}: {
  def: AutomationDefinition;
  options?: EditorOptions;
  onInsert: (token: string) => void;
  /** Only the icon, inside a one-line field. */
  compact?: boolean;
  /** Also what only the business's own system may see: links to answer on. */
  forApi?: boolean;
}) {
  const saved = savedValues(def, options).filter((v) => forApi || !v.forApi);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Insert detail"
            title="Insert detail"
          >
            <Icon name="add" />
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="xs" className="-ml-2 text-muted-foreground">
            <Icon name="add" />
            Insert detail
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? "end" : "start"} className="max-h-72 overflow-y-auto">
        {savedGroups
          .map((g) => ({ group: g, items: saved.filter((v) => v.group === g) }))
          .filter((g) => g.items.length)
          .map((g, i) => (
            <div key={g.group}>
              {i > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel>{g.group}</DropdownMenuLabel>
              {g.items.map((v) => (
                <DropdownMenuItem key={v.path} onSelect={() => onInsert(`{{${v.path}}}`)}>
                  {v.label}
                </DropdownMenuItem>
              ))}
            </div>
          ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A text that can hold {{details}}, with a menu to insert them: answers, worked-out values, contact. */
export function TextWithVariables({
  label,
  hint,
  value,
  onChange,
  def,
  options,
  rows = 4,
  max,
  optional,
  mono,
  placeholder,
  forApi,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  def: AutomationDefinition;
  options?: EditorOptions;
  rows?: number;
  max?: number;
  optional?: boolean;
  /** For addresses and JSON. */
  mono?: boolean;
  placeholder?: string;
  forApi?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <Field label={label} hint={hint} optional={optional}>
      {(control) => (
        <div className="flex flex-col gap-1">
          <Textarea
            {...control}
            ref={ref}
            rows={rows}
            value={value}
            maxLength={max}
            placeholder={placeholder}
            spellCheck={mono ? false : undefined}
            className={mono ? "font-mono text-[13px] break-all md:text-[13px]" : undefined}
            onChange={(e) => onChange(e.target.value)}
          />
          <div className="flex items-center justify-between">
            <InsertDetail
              def={def}
              options={options}
              forApi={forApi}
              onInsert={(t) => insertAt(ref, value, onChange, t)}
            />
            {max ? (
              <span className="text-xs text-muted-foreground tabular-nums">
                {value.length}/{max}
              </span>
            ) : null}
          </div>
        </div>
      )}
    </Field>
  );
}

/** The same on one line, for a header, a query value or a form field. */
export function InputWithVariables({
  value,
  onChange,
  def,
  options,
  placeholder,
  control,
  forApi,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  def: AutomationDefinition;
  options?: EditorOptions;
  placeholder?: string;
  control?: FieldControlProps;
  forApi?: boolean;
  "aria-label"?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <TextInput
      {...control}
      ref={ref}
      aria-label={ariaLabel}
      className="font-mono text-[13px]"
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      trailing={
        <InsertDetail
          compact
          forApi={forApi}
          def={def}
          options={options}
          onInsert={(t) => insertAt(ref, value, onChange, t)}
        />
      }
    />
  );
}
