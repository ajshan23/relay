"use client";

import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@relay/ui/ui/chart";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { cn } from "@/lib/utils";
import { count, duration, shortDay } from "./format";

/*
 * The charts Insights uses, on shadcn's chart component (Recharts). Colours come from the theme:
 * chart-1 is the AI agent, chart-2 the team, the rest in order.
 */

type Row = Record<string, string | number | null>;

const axisDay = {
  dataKey: "day",
  tickLine: false,
  axisLine: false,
  tickMargin: 8,
  minTickGap: 24,
  tickFormatter: (v: string) => shortDay(v),
} as const;

/** Stacked areas per day (conversations answered by the AI agent and by the team). */
export function StackedAreaByDay({
  data,
  config,
  keys,
  className,
}: {
  data: Row[];
  config: ChartConfig;
  keys: string[];
  className?: string;
}) {
  return (
    <ChartContainer config={config} className={cn("aspect-auto h-64 w-full", className)}>
      <AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <defs>
          {keys.map((k) => (
            <linearGradient key={k} id={`fill-${k}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={`var(--color-${k})`} stopOpacity={0.6} />
              <stop offset="95%" stopColor={`var(--color-${k})`} stopOpacity={0.05} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} />
        <XAxis {...axisDay} />
        <YAxis width={32} tickLine={false} axisLine={false} allowDecimals={false} />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent labelFormatter={(v) => shortDay(String(v))} indicator="dot" />}
        />
        {keys.map((k) => (
          <Area
            key={k}
            dataKey={k}
            type="monotone"
            stackId="a"
            fill={`url(#fill-${k})`}
            stroke={`var(--color-${k})`}
            strokeWidth={2}
          />
        ))}
        <ChartLegend content={<ChartLegendContent />} />
      </AreaChart>
    </ChartContainer>
  );
}

/** Side-by-side bars per day. */
export function BarsByDay({ data, config, keys }: { data: Row[]; config: ChartConfig; keys: string[] }) {
  return (
    <ChartContainer config={config} className="aspect-auto h-64 w-full">
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis {...axisDay} />
        <YAxis width={32} tickLine={false} axisLine={false} allowDecimals={false} />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent labelFormatter={(v) => shortDay(String(v))} />}
        />
        {keys.map((k) => (
          <Bar key={k} dataKey={k} fill={`var(--color-${k})`} radius={3} />
        ))}
        <ChartLegend content={<ChartLegendContent />} />
      </BarChart>
    </ChartContainer>
  );
}

/** Lines per day for times in seconds (reply time), labelled in minutes. */
export function DurationLinesByDay({
  data,
  config,
  keys,
}: {
  data: Row[];
  config: ChartConfig;
  keys: string[];
}) {
  return (
    <ChartContainer config={config} className="aspect-auto h-64 w-full">
      <LineChart data={data} margin={{ left: 4, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis {...axisDay} />
        <YAxis width={64} tickLine={false} axisLine={false} tickFormatter={(v: number) => duration(v)} />
        <ChartTooltip
          cursor={false}
          content={
            <ChartTooltipContent
              labelFormatter={(v) => shortDay(String(v))}
              formatter={(value, name) => (
                <span className="flex w-full justify-between gap-4">
                  <span className="text-muted-foreground">{config[String(name)]?.label ?? name}</span>
                  <span className="font-medium tabular-nums">{duration(Number(value))}</span>
                </span>
              )}
            />
          }
        />
        {keys.map((k) => (
          <Line
            key={k}
            dataKey={k}
            type="monotone"
            stroke={`var(--color-${k})`}
            strokeWidth={2}
            dot={false}
            connectNulls
          />
        ))}
        <ChartLegend content={<ChartLegendContent />} />
      </LineChart>
    </ChartContainer>
  );
}

/** Horizontal bars for a short ranked list (hand-over reasons). */
export function RankedBars({ data }: { data: { label: string; count: number }[] }) {
  const config = { count: { label: "Chats", color: "var(--chart-3)" } } satisfies ChartConfig;
  return (
    <ChartContainer
      config={config}
      className="aspect-auto w-full"
      style={{ height: Math.max(120, data.length * 40) }}
    >
      <BarChart data={data} layout="vertical" margin={{ left: 0, right: 24 }}>
        <XAxis type="number" hide allowDecimals={false} />
        <YAxis
          type="category"
          dataKey="label"
          width={160}
          tickLine={false}
          axisLine={false}
          tickFormatter={(v: string) =>
            v.length > 24 ? `${v.slice(0, 23)}…` : v.charAt(0).toUpperCase() + v.slice(1)
          }
        />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideIndicator />} />
        <Bar dataKey="count" fill="var(--color-count)" radius={4} />
      </BarChart>
    </ChartContainer>
  );
}

const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hours = Array.from({ length: 24 }, (_, i) => i);

/** Customer messages by weekday and hour: darker is busier. */
export function BusiestHours({ data }: { data: { dow: number; hour: number; count: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  const at = new Map(data.map((d) => [`${d.dow}:${d.hour}`, d.count]));
  const busiest = [...data].sort((a, b) => b.count - a.count)[0];
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <div className="grid min-w-[560px] grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] gap-0.5 text-[10px] text-muted-foreground">
          <span />
          {hours.map((h) => (
            <span key={`h${h}`} className="text-center tabular-nums">
              {h % 3 === 0 ? h : ""}
            </span>
          ))}
          {dayNames.map((name, i) => (
            <div key={name} className="contents">
              <span className="flex items-center text-xs">{name}</span>
              {hours.map((h) => {
                const n = at.get(`${i + 1}:${h}`) ?? 0;
                return (
                  <span
                    key={`${name}${h}`}
                    title={`${name} ${String(h).padStart(2, "0")}:00 · ${count(n)} ${n === 1 ? "message" : "messages"}`}
                    className="aspect-square rounded-[3px] bg-muted"
                    style={
                      n ? { backgroundColor: "var(--chart-1)", opacity: 0.15 + 0.85 * (n / max) } : undefined
                    }
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {busiest
          ? `Busiest: ${dayNames[busiest.dow - 1]} around ${String(busiest.hour).padStart(2, "0")}:00. Times are in the branch's timezone.`
          : "No customer messages in this period."}
      </p>
    </div>
  );
}
