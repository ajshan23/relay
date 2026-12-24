import type { AutomationDefinition, Starter, StarterBusiness } from "@relay/core/automations";
import { starters } from "@relay/core/automations";
import { and, asc, desc, eq, ilike, ne, or, schema } from "@relay/db";
import type { AppContext } from "../../context";

/*
 * The ready-made automations worth offering a business once WhatsApp is connected, filled in with what
 * Relay knows about it: people from ads, feedback after a visit, booking reminders. All are off until
 * someone switches them on. The welcome menu and the after-hours reply aren't offered here: they'd take
 * chats away from the AI agent.
 */

/** Switched on by making and publishing an automation; the reminders are a booking setting. */
const offered = ["ad_lead", "feedback"] as const;

export type ReadyItem = {
  id: (typeof offered)[number] | "booking_reminders";
  name: string;
  description: string;
  /** The first message a customer gets, and what they can tap. */
  preview: { text: string; options: string[] } | null;
  /** What happens after they answer. */
  afterwards: string;
  /**
   * off: one tap away. draft/paused: started, open it. For reminders: bookings_off, needs_template (WhatsApp
   * wants an approved message), waiting (for that approval), choose_template (approved, not chosen yet).
   */
  state:
    | "off"
    | "draft"
    | "paused"
    | "on"
    | "bookings_off"
    | "needs_template"
    | "waiting"
    | "choose_template";
  automationId: string | null;
};

type Place = { orgId: string; branchId: string };

/** What Relay knows about a branch's business, for filling in a ready-made automation. */
export async function businessOf(ctx: AppContext, { orgId, branchId }: Place): Promise<StarterBusiness> {
  const R = schema.learnRun;
  const I = schema.catalogItem;
  const A = schema.aiAgent;
  const [orgs, items, runs, agents] = await Promise.all([
    ctx.db
      .select({ name: schema.organization.name })
      .from(schema.organization)
      .where(eq(schema.organization.id, orgId)),
    ctx.db
      .select({ title: I.title })
      .from(I)
      .where(and(eq(I.organizationId, orgId), eq(I.branchId, branchId), eq(I.status, "active")))
      .orderBy(asc(I.createdAt), asc(I.id))
      .limit(30),
    ctx.db
      .select({ facts: R.facts })
      .from(R)
      .where(and(eq(R.organizationId, orgId), eq(R.branchId, branchId), eq(R.status, "ready")))
      .orderBy(desc(R.createdAt))
      .limit(1),
    ctx.db
      .select({ id: A.id })
      .from(A)
      .where(and(eq(A.organizationId, orgId), eq(A.branchId, branchId), eq(A.status, "live")))
      // The one that answers new chats first.
      .orderBy(desc(A.answerUnclaimed), asc(A.createdAt))
      .limit(1),
  ]);
  const facts = runs[0]?.facts;
  // The catalogue is what they confirmed; what was read on the website comes after it.
  const offers = items.length >= 2 ? items.map((i) => i.title) : (facts?.services ?? []).map((s) => s.name);
  return {
    name: orgs[0]?.name ?? "us",
    sells: facts?.sells ?? null,
    offers,
    agentId: agents[0]?.id ?? null,
  };
}

/** The first question of an automation as the customer sees it ("Hi Sara!"). */
function previewOf(def: AutomationDefinition): ReadyItem["preview"] {
  const first = def.nodes.find((n) => n.type === "ask_question");
  if (!first) return null;
  const c = first.config as { text: string; answer: { options?: { title: string }[] } };
  return {
    text: c.text.replace("{{contact.first_name|there}}", "Sara"),
    options: (c.answer.options ?? []).map((o) => o.title),
  };
}

const hours = (h: number) =>
  h % 24 === 0 ? (h === 24 ? "a day" : `${h / 24} days`) : h === 1 ? "an hour" : `${h} hours`;

export async function readyMade(ctx: AppContext, place: Place): Promise<ReadyItem[]> {
  const a = schema.automation;
  const { orgId, branchId } = place;
  const [business, mine, reminders] = await Promise.all([
    businessOf(ctx, place),
    ctx.db
      .select({ id: a.id, starterId: a.starterId, status: a.status, triggerType: a.triggerType })
      .from(a)
      .where(and(eq(a.organizationId, orgId), eq(a.branchId, branchId), ne(a.status, "archived")))
      .orderBy(desc(a.updatedAt)),
    bookingReminders(ctx, place),
  ]);
  const agentName = business.agentId ? await nameOf(ctx, business.agentId) : null;
  const words: Record<(typeof offered)[number], Pick<ReadyItem, "name" | "description" | "afterwards">> = {
    ad_lead: {
      name: "People from your ads",
      description: "When someone taps your Facebook or Instagram ad and writes to you.",
      afterwards: agentName
        ? `Then ${agentName} answers and carries on the chat.`
        : "Then it asks when to call them, and your team gets the chat with a note.",
    },
    feedback: {
      name: "Ask how it went",
      description: "Your team starts it from a chat, within a day of the customer's last message.",
      afterwards: "Happy customers get a thank you. Unhappy ones go to your team at once, with the reason.",
    },
  };
  const order = { live: 0, paused: 1, draft: 2, archived: 3 };
  const items = offered.flatMap((id): ReadyItem[] => {
    const own = mine.filter((m) => m.starterId === id).sort((x, y) => order[x.status] - order[y.status])[0];
    // They already answer ad clicks their own way.
    const other = id === "ad_lead" && mine.some((m) => m.status === "live" && m.triggerType === "ad_click");
    const starter = starters.find((s) => s.id === id) as Starter;
    const state = own?.status === "live" || other ? "on" : own ? (own.status as "draft" | "paused") : "off";
    return [
      {
        id,
        ...words[id],
        preview: previewOf(starter.build({ timezone: "UTC", business })),
        state,
        automationId: own?.id ?? null,
      },
    ];
  });
  return reminders ? [...items, reminders] : items;
}

async function nameOf(ctx: AppContext, agentId: string) {
  const A = schema.aiAgent;
  const [row] = await ctx.db.select({ name: A.name }).from(A).where(eq(A.id, agentId));
  return row?.name ?? "Mira";
}

/** Relay's own booking reminders: what's still missing before customers get them. */
async function bookingReminders(ctx: AppContext, { orgId, branchId }: Place): Promise<ReadyItem | null> {
  const S = schema.bookingSetting;
  const T = schema.messageTemplate;
  const TC = schema.templateChannel;
  const CA = schema.channelAccount;
  const [s] = await ctx.db.select().from(S).where(eq(S.branchId, branchId));
  // The one they chose, or one made from the ready-made "Booking reminder", on this branch's numbers.
  const theirs = or(ilike(T.name, "booking%reminder%"), eq(T.id, s?.reminderTemplateId ?? ""));
  const copies = s?.enabled
    ? await ctx.db
        .select({ id: T.id, status: TC.status })
        .from(T)
        .innerJoin(TC, eq(TC.templateId, T.id))
        .innerJoin(CA, eq(CA.id, TC.channelAccountId))
        .where(and(eq(T.organizationId, orgId), eq(CA.branchId, branchId), theirs))
    : [];
  const on = (s?.reminders ?? []).filter((r) => r.enabled).map((r) => r.hoursBefore);
  const base = {
    id: "booking_reminders" as const,
    name: "Booking reminders",
    description: "Before each booking made in Relay, by Mira or your team.",
    preview: {
      text: "Hi Sara, this is a reminder of your booking on Saturday at 10:30 am.",
      options: ["Confirm", "Change"],
    },
    afterwards: `Sent ${(on.length ? on : [24, 2])
      .sort((x, y) => y - x)
      .map(hours)
      .join(" and ")} before.`,
    automationId: null,
  };
  if (!s?.enabled) return { ...base, state: "bookings_off" };
  if (!on.length) return { ...base, state: "off" };
  const chosen = s.reminderTemplateId ? copies.filter((c) => c.id === s.reminderTemplateId) : [];
  if (chosen.some((c) => c.status === "ready")) return { ...base, state: "on" };
  if (chosen.some((c) => c.status === "in_review")) return { ...base, state: "waiting" };
  const others = copies.filter((c) => c.id !== s.reminderTemplateId);
  if (others.some((c) => c.status === "ready")) return { ...base, state: "choose_template" };
  if (others.some((c) => c.status === "in_review")) return { ...base, state: "waiting" };
  return { ...base, state: "needs_template" };
}
