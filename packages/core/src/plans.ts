/*
 * Relay's plans (agreed 28 Nov 2026): priced per business with a team included. Limits and features
 * are enforced in the API and worker; prices are shown in the app (payments come later). A business
 * on a trial gets Growth for 14 days. Enterprise is set per business through overrides.
 */

export const planKeys = ["trial", "starter", "growth", "pro", "scale", "enterprise"] as const;
export type PlanKey = (typeof planKeys)[number];

export type PlanLimits = {
  branches: number;
  numbers: number;
  members: number;
  aiAgents: number;
  /** AI credits included each month. */
  aiCredits: number;
  /** People reached by broadcasts each month. */
  broadcastRecipients: number;
  /** Automations live at once. */
  liveAutomations: number;
  storageGB: number;
};

export type PlanFeatures = {
  /** Call recordings, transcripts and AI summaries. */
  callRecording: boolean;
  /** Google Calendar, Meet and Tasks. */
  googleIntegrations: boolean;
  /** The AI agent replies with voice notes. */
  voiceReplies: boolean;
  /** The AI agent answers WhatsApp calls. */
  aiCalls: boolean;
  /** The AI agent uses the business's own API and MCP tools. */
  ownTools: boolean;
  /** Custom roles beyond the built-in ones. */
  customRoles: boolean;
};

export type Currency = "usd" | "aed" | "eur" | "gbp";
export type Prices = Record<Currency, number>;

export type PlanDefinition = {
  key: PlanKey;
  name: string;
  /** Monthly list price; null for trial and Enterprise. */
  price: Prices | null;
  limits: PlanLimits;
  features: PlanFeatures;
};

const UNLIMITED = 1_000_000_000;
export const isUnlimited = (n: number) => n >= UNLIMITED;

const all: PlanFeatures = {
  callRecording: true,
  googleIntegrations: true,
  voiceReplies: true,
  aiCalls: true,
  ownTools: true,
  customRoles: true,
};
const growthFeatures: PlanFeatures = { ...all, ownTools: false, customRoles: false };

export const plans: Record<PlanKey, PlanDefinition> = {
  trial: {
    key: "trial",
    name: "Free trial",
    price: null,
    limits: {
      branches: 3,
      numbers: 3,
      members: 15,
      aiAgents: 3,
      aiCredits: 1_000,
      broadcastRecipients: 1_000,
      liveAutomations: 50,
      storageGB: 5,
    },
    features: growthFeatures,
  },
  starter: {
    key: "starter",
    name: "Starter",
    price: { usd: 149, aed: 549, eur: 139, gbp: 119 },
    limits: {
      branches: 1,
      numbers: 1,
      members: 5,
      aiAgents: 1,
      aiCredits: 2_500,
      broadcastRecipients: 10_000,
      liveAutomations: 10,
      storageGB: 5,
    },
    features: {
      callRecording: false,
      googleIntegrations: false,
      voiceReplies: false,
      aiCalls: false,
      ownTools: false,
      customRoles: false,
    },
  },
  growth: {
    key: "growth",
    name: "Growth",
    price: { usd: 399, aed: 1469, eur: 369, gbp: 319 },
    limits: {
      branches: 3,
      numbers: 3,
      members: 15,
      aiAgents: 3,
      aiCredits: 10_000,
      broadcastRecipients: 100_000,
      liveAutomations: 50,
      storageGB: 25,
    },
    features: growthFeatures,
  },
  pro: {
    key: "pro",
    name: "Pro",
    price: { usd: 899, aed: 3299, eur: 829, gbp: 719 },
    limits: {
      branches: 10,
      numbers: 10,
      members: 40,
      aiAgents: 10,
      aiCredits: 30_000,
      broadcastRecipients: 500_000,
      liveAutomations: UNLIMITED,
      storageGB: 100,
    },
    features: all,
  },
  scale: {
    key: "scale",
    name: "Scale",
    price: { usd: 1799, aed: 6599, eur: 1649, gbp: 1429 },
    limits: {
      branches: 25,
      numbers: 25,
      members: 100,
      aiAgents: 25,
      aiCredits: 75_000,
      broadcastRecipients: 2_000_000,
      liveAutomations: UNLIMITED,
      storageGB: 250,
    },
    features: all,
  },
  enterprise: {
    key: "enterprise",
    name: "Enterprise",
    price: null,
    limits: {
      branches: 50,
      numbers: 50,
      members: 250,
      aiAgents: 50,
      aiCredits: 200_000,
      broadcastRecipients: 5_000_000,
      liveAutomations: UNLIMITED,
      storageGB: 1_000,
    },
    features: all,
  },
};

/** Monthly add-on prices. */
export const addOnPrices = {
  member: { usd: 24, aed: 89, eur: 22, gbp: 19 },
  number: { usd: 29, aed: 109, eur: 27, gbp: 23 },
  branch: { usd: 149, aed: 549, eur: 139, gbp: 119 },
  storage100GB: { usd: 29, aed: 109, eur: 27, gbp: 23 },
} satisfies Record<string, Prices>;

/** Paying quarterly or yearly lowers the monthly price. */
export const billingDiscounts = { m: 0, q: 0.1, y: 0.2 } as const;
export type BillingPeriod = keyof typeof billingDiscounts;

export const trialDays = 14;
/** Days after "paid until" before a plan counts as expired. */
export const graceDays = 7;

/** Add-ons bought on top of the plan (an extra branch includes one number). */
export type PlanExtras = Partial<{ members: number; numbers: number; branches: number; storageGB: number }>;

/** What a business's plan row holds (organization_plan). */
export type PlanRow = {
  plan: PlanKey;
  trialEndsAt: Date | null;
  paidUntil: Date | null;
  extras: PlanExtras;
  /** Enterprise (or any special deal): limits and features set for this business. */
  overrides: Partial<PlanLimits & PlanFeatures>;
};

export type EffectivePlan = {
  key: PlanKey;
  name: string;
  /** trialing: on the free trial; active: paid or complimentary; expired: trial over or unpaid. */
  status: "trialing" | "active" | "expired";
  /** When the trial ends or what's paid runs out; null when there is no end. */
  endsAt: Date | null;
  limits: PlanLimits;
  features: PlanFeatures;
};

const DAY = 86_400_000;
const limitKeys = Object.keys(plans.growth.limits) as (keyof PlanLimits)[];
const featureKeys = Object.keys(plans.growth.features) as (keyof PlanFeatures)[];

/**
 * A business's plan as it applies now: the plan's limits plus its add-ons and overrides, and whether
 * it is still running. An expired plan keeps the inbox, replies and calls (customers are never cut
 * off) but its AI allowance is 0 and nothing new can be added.
 */
export function effectivePlan(row: PlanRow | null, now = new Date()): EffectivePlan {
  const r: PlanRow = row ?? { plan: "trial", trialEndsAt: null, paidUntil: null, extras: {}, overrides: {} };
  const base = plans[r.plan] ?? plans.trial;
  const limits = { ...base.limits };
  const features = { ...base.features };
  const x = r.extras ?? {};
  limits.members += x.members ?? 0;
  limits.numbers += (x.numbers ?? 0) + (x.branches ?? 0);
  limits.branches += x.branches ?? 0;
  limits.storageGB += x.storageGB ?? 0;
  for (const k of limitKeys) {
    const v = r.overrides?.[k];
    if (typeof v === "number") limits[k] = v;
  }
  for (const k of featureKeys) {
    const v = r.overrides?.[k];
    if (typeof v === "boolean") features[k] = v;
  }
  let status: EffectivePlan["status"] = "active";
  let endsAt: Date | null = null;
  if (r.plan === "trial") {
    endsAt = r.trialEndsAt;
    status = endsAt && endsAt.getTime() < now.getTime() ? "expired" : "trialing";
  } else if (r.paidUntil) {
    endsAt = r.paidUntil;
    if (r.paidUntil.getTime() + graceDays * DAY < now.getTime()) status = "expired";
  }
  if (status === "expired") limits.aiCredits = 0;
  return { key: base.key, name: base.name, status, endsAt, limits, features };
}

/** The cheapest plan that has a feature, for "Available on Growth". */
export function planWith(feature: keyof PlanFeatures): PlanDefinition {
  const order: PlanKey[] = ["starter", "growth", "pro", "scale", "enterprise"];
  return plans[order.find((k) => plans[k].features[feature]) ?? "enterprise"];
}

/** The cheapest plan whose limit is at least `need`. */
export function planWithRoom(limit: keyof PlanLimits, need: number): PlanDefinition {
  const order: PlanKey[] = ["starter", "growth", "pro", "scale", "enterprise"];
  return plans[order.find((k) => plans[k].limits[limit] >= need) ?? "enterprise"];
}

export const featureNames: Record<keyof PlanFeatures, string> = {
  callRecording: "Call recordings and transcripts",
  googleIntegrations: "Google Calendar, Meet and Tasks",
  voiceReplies: "Voice-note replies",
  aiCalls: "AI agent answering calls",
  ownTools: "Your own tools for the AI agent",
  customRoles: "Custom roles",
};

export const limitNames: Record<keyof PlanLimits, { one: string; many: string }> = {
  branches: { one: "branch", many: "branches" },
  numbers: { one: "WhatsApp number", many: "WhatsApp numbers" },
  members: { one: "team member", many: "team members" },
  aiAgents: { one: "AI agent", many: "AI agents" },
  aiCredits: { one: "AI credit a month", many: "AI credits a month" },
  broadcastRecipients: { one: "broadcast recipient a month", many: "broadcast recipients a month" },
  liveAutomations: { one: "live automation", many: "live automations" },
  storageGB: { one: "GB of storage", many: "GB of storage" },
};
