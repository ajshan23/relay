"use client";

import { SelectField } from "@relay/ui/components/select-field";
import { TextInput } from "@relay/ui/components/text-input";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import type { Range } from "./queries";

/*
 * The period every report uses, kept in the URL (?from=&to=, local dates) so a link opens the same view.
 * Presets cover the usual questions; Custom shows two dates.
 */

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function addDays(date: string, n: number) {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  return iso(new Date(y, m - 1, d + n));
}

export function presetRange(preset: string, today = iso(new Date())): Range {
  const [y = 0, m = 1] = today.split("-").map(Number);
  switch (preset) {
    case "30":
      return { from: addDays(today, -29), to: today };
    case "90":
      return { from: addDays(today, -89), to: today };
    case "month":
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case "last-month": {
      const first = new Date(y, m - 2, 1);
      const last = new Date(y, m - 1, 0);
      return { from: iso(first), to: iso(last) };
    }
    case "week": {
      const dow = new Date(`${today}T12:00:00`).getDay() || 7;
      return { from: addDays(today, 1 - dow), to: today };
    }
    default:
      return { from: addDays(today, -6), to: today };
  }
}

const presets = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "custom", label: "Custom" },
] as const;

/** The period in the URL, else the last 7 days. */
export function usePeriod() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const from = params.get("from");
  const to = params.get("to");
  const range = useMemo<Range>(
    () => (from && to && from <= to ? { from, to } : presetRange("7")),
    [from, to],
  );
  const preset = useMemo(() => {
    for (const p of presets) {
      if (p.value === "custom") continue;
      const r = presetRange(p.value);
      if (r.from === range.from && r.to === range.to) return p.value;
    }
    return "custom";
  }, [range]);
  const setRange = useCallback(
    (r: Range) => {
      const s = new URLSearchParams(params.toString());
      s.set("from", r.from);
      s.set("to", r.to);
      router.replace(`${pathname}?${s.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );
  return { range, preset, setRange };
}

export function PeriodPicker() {
  const { range, preset, setRange } = usePeriod();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SelectField
        size="sm"
        aria-label="Period"
        options={presets}
        value={preset}
        onValueChange={(v) => {
          if (v !== "custom") setRange(presetRange(v));
          else setRange(range);
        }}
        className="w-40"
      />
      {preset === "custom" ? (
        <>
          <TextInput
            size="sm"
            type="date"
            aria-label="From"
            value={range.from}
            max={range.to}
            onChange={(e) => e.target.value && setRange({ from: e.target.value, to: range.to })}
            className="w-38"
          />
          <span className="text-sm text-muted-foreground">to</span>
          <TextInput
            size="sm"
            type="date"
            aria-label="To"
            value={range.to}
            min={range.from}
            max={iso(new Date())}
            onChange={(e) => e.target.value && setRange({ from: range.from, to: e.target.value })}
            className="w-38"
          />
        </>
      ) : null}
    </div>
  );
}
