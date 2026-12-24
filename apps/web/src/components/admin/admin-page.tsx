"use client";

import {
  featureNames,
  isUnlimited,
  type PlanExtras,
  type PlanFeatures,
  type PlanKey,
  type PlanLimits,
  planKeys,
  plans,
} from "@relay/core/plans";
import { createDataTableColumns, DataTable } from "@relay/ui/components/data-table";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Field, FieldGroup } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { ModalActions } from "@relay/ui/components/modal";
import { PageHeader } from "@relay/ui/components/page-header";
import { Panel, Section } from "@relay/ui/components/section";
import { SelectField } from "@relay/ui/components/select-field";
import { SidePanel } from "@relay/ui/components/side-panel";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { FirstDaysPanel, FirstDayTimeline, FurthestStep } from "@/components/admin/first-days";
import { SystemPanel } from "@/components/admin/system-panel";
import { formatDate } from "@/components/settings/plan";
import { formatBytes } from "@/components/settings/storage-settings";
import { ApiError, api, type MePlan } from "@/lib/api";
import { useMe } from "@/lib/me";

/*
 * Relay admin (people in PLATFORM_ADMIN_EMAILS only): every business with its plan and use, and a
 * side panel to set the plan, "paid until", add-ons, special limits for Enterprise deals, and to add
 * AI credits. Payments come later, so this is how a plan is changed for now.
 */

type Stored = {
  plan: PlanKey;
  billingPeriod: "m" | "q" | "y";
  currency: "usd" | "aed" | "eur" | "gbp";
  trialEndsAt: string | null;
  paidUntil: string | null;
  extras: PlanExtras;
  overrides: Partial<Record<keyof PlanLimits | keyof PlanFeatures, number | boolean>>;
  note: string | null;
  updatedAt: string;
};

type Org = {
  id: string;
  name: string;
  createdAt: string;
  plan: MePlan;
  stored: Stored | null;
  usage: {
    branches: number;
    numbers: number;
    members: number;
    aiAgents: number;
    liveAutomations: number;
    broadcastRecipients: number;
    aiCreditsUsed: number;
    aiCreditsBought: number;
    storageBytes: number;
  };
};

const orgsKey = ["admin", "orgs"] as const;
const col = createDataTableColumns<Org>();
const n = (v: number) => (isUnlimited(v) ? "∞" : v.toLocaleString("en-US"));

const statusTag = (p: MePlan) =>
  p.status === "expired" ? (
    <Tag size="sm" tone="danger">
      Ended
    </Tag>
  ) : p.status === "trialing" ? (
    <Tag size="sm" tone="primary">
      Trial
    </Tag>
  ) : (
    <Tag size="sm" tone="good">
      Active
    </Tag>
  );

const errText = (err: unknown) =>
  err instanceof ApiError ? err.message : "Something went wrong. Try again.";

export function AdminPage() {
  const { me } = useMe();
  const q = useQuery({
    queryKey: orgsKey,
    queryFn: () => api<{ orgs: Org[] }>("/admin/orgs").then((r) => r.orgs),
    enabled: !!me.platformAdmin,
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const open = q.data?.find((o) => o.id === openId) ?? null;

  const columns = useMemo(
    () => [
      col.accessor("name", {
        header: "Business",
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{row.original.name}</span>
            <span className="truncate text-[13px] text-muted-foreground">
              Joined {formatDate(row.original.createdAt)}
            </span>
            <FurthestStep id={row.original.id} />
          </span>
        ),
      }),
      col.display({
        id: "plan",
        header: "Plan",
        cell: ({ row }) => (
          <span className="flex flex-wrap items-center gap-2">
            <span>{row.original.plan.name}</span>
            {statusTag(row.original.plan)}
          </span>
        ),
      }),
      col.display({
        id: "ends",
        header: "Ends",
        cell: ({ row }) => (
          <span className="text-[13px] text-muted-foreground">
            {row.original.plan.endsAt ? formatDate(row.original.plan.endsAt) : "No end"}
          </span>
        ),
      }),
      col.display({
        id: "use",
        header: "Numbers · team · agents",
        cell: ({ row }) => {
          const { usage: u, plan: p } = row.original;
          return (
            <span className="text-[13px] tabular-nums">
              {u.numbers}/{n(p.limits.numbers)} · {u.members}/{n(p.limits.members)} · {u.aiAgents}/
              {n(p.limits.aiAgents)}
            </span>
          );
        },
      }),
      col.display({
        id: "credits",
        header: "AI credits",
        cell: ({ row }) => {
          const { usage: u, plan: p } = row.original;
          return (
            <span className="text-[13px] tabular-nums">
              {u.aiCreditsUsed.toLocaleString("en-US")} / {n(p.limits.aiCredits)}
              {u.aiCreditsBought ? (
                <span className="text-muted-foreground"> +{u.aiCreditsBought.toLocaleString("en-US")}</span>
              ) : null}
            </span>
          );
        },
      }),
    ],
    [],
  );

  if (!me.platformAdmin)
    return (
      <EmptyState
        className="mt-24"
        icon={<Icon name="lock" />}
        title="Nothing here"
        description="This page is for Relay's own team."
      />
    );

  const rows = (q.data ?? []).filter((o) => o.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="mx-auto w-full max-w-6xl pb-12">
      <PageHeader
        title="Relay admin"
        description="Every business on Relay: its plan, what it uses, and AI credits."
      />
      <div className="px-5 pt-6 sm:px-8">
        <SystemPanel />
      </div>
      <div className="px-5 pt-8 sm:px-8">
        <FirstDaysPanel />
      </div>
      <div className="flex flex-col gap-4 px-5 pt-8 sm:px-8">
        <TextInput
          type="search"
          placeholder="Search businesses"
          aria-label="Search businesses"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        {q.isError ? (
          <EmptyState
            icon={<Icon name="alert" />}
            title="Couldn't load businesses"
            description={errText(q.error)}
            action={<Button onClick={() => q.refetch()}>Try again</Button>}
          />
        ) : (
          <DataTable
            aria-label="Businesses"
            columns={columns}
            data={rows}
            loading={q.isPending}
            getRowId={(o) => o.id}
            onRowClick={(o) => setOpenId(o.id)}
            pageSize={50}
          />
        )}
      </div>
      {open ? <OrgPanel key={open.id} org={open} onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ side panel

const limitKeys = Object.keys(plans.growth.limits) as (keyof PlanLimits)[];
const featureKeys = Object.keys(plans.growth.features) as (keyof PlanFeatures)[];
const limitLabels: Record<keyof PlanLimits, string> = {
  branches: "Branches",
  numbers: "WhatsApp numbers",
  members: "Team members",
  aiAgents: "AI agents",
  aiCredits: "AI credits a month",
  broadcastRecipients: "Broadcast recipients a month",
  liveAutomations: "Live automations",
  storageGB: "Storage (GB)",
};

const dateOnly = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
/** A picked date means "through the end of that day" (UTC). */
const endOfDay = (d: string) => (d ? new Date(`${d}T23:59:59.000Z`).toISOString() : null);
const toInt = (s: string) => {
  const v = Number.parseInt(s, 10);
  return Number.isFinite(v) && v >= 0 ? v : 0;
};

function OrgPanel({ org, onClose }: { org: Org; onClose: () => void }) {
  const qc = useQueryClient();
  const s = org.stored;
  const [plan, setPlan] = useState<PlanKey>(s?.plan ?? org.plan.key);
  const [period, setPeriod] = useState<Stored["billingPeriod"]>(s?.billingPeriod ?? "m");
  const [currency, setCurrency] = useState<Stored["currency"]>(s?.currency ?? "usd");
  const [trialEnds, setTrialEnds] = useState(dateOnly(s?.trialEndsAt ?? null));
  const [paidUntil, setPaidUntil] = useState(dateOnly(s?.paidUntil ?? null));
  const [extras, setExtras] = useState({
    members: String(s?.extras.members ?? 0),
    numbers: String(s?.extras.numbers ?? 0),
    branches: String(s?.extras.branches ?? 0),
    storageGB: String(s?.extras.storageGB ?? 0),
  });
  const [limitOv, setLimitOv] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      limitKeys.map((k) => [k, typeof s?.overrides[k] === "number" ? String(s.overrides[k]) : ""]),
    ),
  );
  const [featureOv, setFeatureOv] = useState<Record<string, "plan" | "on" | "off">>(() =>
    Object.fromEntries(
      featureKeys.map((k) => [
        k,
        typeof s?.overrides[k] === "boolean" ? (s.overrides[k] ? "on" : "off") : "plan",
      ]),
    ),
  );
  const [note, setNote] = useState(s?.note ?? "");
  const [credits, setCredits] = useState("");
  const [creditNote, setCreditNote] = useState("");

  const save = useMutation({
    mutationFn: () => {
      const overrides: Record<string, number | boolean> = {};
      for (const k of limitKeys) if (limitOv[k]?.trim()) overrides[k] = toInt(limitOv[k]);
      for (const k of featureKeys) if (featureOv[k] !== "plan") overrides[k] = featureOv[k] === "on";
      return api(`/admin/orgs/${org.id}/plan`, {
        method: "PATCH",
        json: {
          plan,
          billingPeriod: period,
          currency,
          trialEndsAt: plan === "trial" ? endOfDay(trialEnds) : (s?.trialEndsAt ?? null),
          paidUntil: plan === "trial" ? null : endOfDay(paidUntil),
          extras: {
            members: toInt(extras.members),
            numbers: toInt(extras.numbers),
            branches: toInt(extras.branches),
            storageGB: toInt(extras.storageGB),
          },
          overrides,
          note: note.trim() || null,
        },
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: orgsKey });
      notify.success(`${org.name} saved`);
    },
    onError: (err) => notify.error("Couldn't save", { description: errText(err) }),
  });

  const addCredits = useMutation({
    mutationFn: () =>
      api(`/admin/orgs/${org.id}/credits`, {
        method: "POST",
        json: { credits: toInt(credits), ...(creditNote.trim() ? { note: creditNote.trim() } : {}) },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: orgsKey });
      notify.success(`${toInt(credits).toLocaleString("en-US")} credits added to ${org.name}`);
      setCredits("");
      setCreditNote("");
    },
    onError: (err) => notify.error("Couldn't add credits", { description: errText(err) }),
  });

  const u = org.usage;
  const L = org.plan.limits;
  const usageRows: [string, string][] = [
    ["Branches", `${u.branches} of ${n(L.branches)}`],
    ["WhatsApp numbers", `${u.numbers} of ${n(L.numbers)}`],
    ["Team members", `${u.members} of ${n(L.members)}`],
    ["AI agents", `${u.aiAgents} of ${n(L.aiAgents)}`],
    ["Live automations", `${u.liveAutomations} of ${n(L.liveAutomations)}`],
    [
      "Broadcast recipients this month",
      `${u.broadcastRecipients.toLocaleString("en-US")} of ${n(L.broadcastRecipients)}`,
    ],
    [
      "AI credits this month",
      `${u.aiCreditsUsed.toLocaleString("en-US")} of ${n(L.aiCredits)} (+${u.aiCreditsBought.toLocaleString("en-US")} bought)`,
    ],
    ["Storage", `${formatBytes(u.storageBytes)} of ${L.storageGB} GB`],
  ];

  return (
    <SidePanel
      open
      onOpenChange={(v) => !v && onClose()}
      title={org.name}
      description={
        <span className="flex flex-wrap items-center gap-2">
          {org.plan.name} {statusTag(org.plan)}
        </span>
      }
      width="lg"
      footer={
        <ModalActions>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save plan"}
          </Button>
        </ModalActions>
      }
    >
      <div className="flex flex-col gap-8">
        <FirstDayTimeline id={org.id} />
        <Section title="Uses now" as="h3">
          <Panel padding="none" className="divide-y">
            {usageRows.map(([label, value]) => (
              <div key={label} className="flex items-center justify-between gap-3 px-4 py-2 text-[13px]">
                <span className="text-muted-foreground">{label}</span>
                <span className="tabular-nums">{value}</span>
              </div>
            ))}
          </Panel>
        </Section>

        <Section title="Plan" as="h3">
          <FieldGroup>
            <Field label="Plan">
              <SelectField<PlanKey>
                value={plan}
                onValueChange={setPlan}
                options={planKeys.map((k) => ({
                  value: k,
                  label: plans[k].name,
                  description: plans[k].price ? `$${plans[k].price.usd} a month` : undefined,
                }))}
              />
            </Field>
            {plan === "trial" ? (
              <Field label="Trial ends" hint="The trial runs through the end of this day (UTC).">
                <TextInput type="date" value={trialEnds} onChange={(e) => setTrialEnds(e.target.value)} />
              </Field>
            ) : (
              <>
                <Field
                  label="Paid until"
                  hint="Leave empty for no end (complimentary). The plan ends 7 days after this date unless it's moved on."
                >
                  <TextInput type="date" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Billed">
                    <SelectField<Stored["billingPeriod"]>
                      value={period}
                      onValueChange={setPeriod}
                      options={[
                        { value: "m", label: "Monthly" },
                        { value: "q", label: "Quarterly (10% off)" },
                        { value: "y", label: "Yearly (20% off)" },
                      ]}
                    />
                  </Field>
                  <Field label="Currency">
                    <SelectField<Stored["currency"]>
                      value={currency}
                      onValueChange={setCurrency}
                      options={[
                        { value: "usd", label: "USD" },
                        { value: "aed", label: "AED" },
                        { value: "eur", label: "EUR" },
                        { value: "gbp", label: "GBP" },
                      ]}
                    />
                  </Field>
                </div>
              </>
            )}
            <Field label="Note" optional hint="Only Relay's team sees this.">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            </Field>
          </FieldGroup>
        </Section>

        <Section
          title="Add-ons"
          description="Bought on top of the plan. An extra branch includes one number."
          as="h3"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {(
              [
                ["members", "Extra team members"],
                ["numbers", "Extra WhatsApp numbers"],
                ["branches", "Extra branches"],
                ["storageGB", "Extra storage (GB)"],
              ] as const
            ).map(([k, label]) => (
              <Field key={k} label={label}>
                <TextInput
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={extras[k]}
                  onChange={(e) => setExtras((x) => ({ ...x, [k]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
        </Section>

        <Section
          title="Special limits"
          description="For Enterprise or a special deal. Empty means the plan's own limit; this replaces the plan and add-ons."
          as="h3"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {limitKeys.map((k) => (
              <Field key={k} label={limitLabels[k]}>
                <TextInput
                  type="number"
                  min={0}
                  inputMode="numeric"
                  placeholder={n(plans[plan].limits[k])}
                  value={limitOv[k] ?? ""}
                  onChange={(e) => setLimitOv((x) => ({ ...x, [k]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            {featureKeys.map((k) => (
              <Field key={k} label={featureNames[k]}>
                <SelectField<"plan" | "on" | "off">
                  value={featureOv[k] ?? "plan"}
                  onValueChange={(v) => setFeatureOv((x) => ({ ...x, [k]: v }))}
                  options={[
                    { value: "plan", label: `As the plan (${plans[plan].features[k] ? "on" : "off"})` },
                    { value: "on", label: "On" },
                    { value: "off", label: "Off" },
                  ]}
                />
              </Field>
            ))}
          </div>
        </Section>

        <Section
          title="Add AI credits"
          description="Bought credits never expire. They're used after the month's included credits."
          as="h3"
        >
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
            <Field label="Credits">
              <TextInput
                type="number"
                min={1}
                inputMode="numeric"
                placeholder="5000"
                value={credits}
                onChange={(e) => setCredits(e.target.value)}
              />
            </Field>
            <Field label="Note" optional>
              <TextInput
                placeholder="Pack of 5,000, paid"
                value={creditNote}
                onChange={(e) => setCreditNote(e.target.value)}
                maxLength={200}
              />
            </Field>
            <Button
              variant="outline"
              disabled={toInt(credits) < 1 || addCredits.isPending}
              onClick={() => addCredits.mutate()}
            >
              {addCredits.isPending ? "Adding…" : "Add credits"}
            </Button>
          </div>
        </Section>
      </div>
    </SidePanel>
  );
}
