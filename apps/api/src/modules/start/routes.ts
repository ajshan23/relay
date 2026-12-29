import { fileStorage, newId } from "@relay/core";
import { agentSettingsSchema } from "@relay/core/agents";
import { lessonLimits } from "@relay/core/chat-lessons";
import {
  type BusinessFacts,
  currencyFor,
  factsTitle,
  type LearnItem,
  type LearnKind,
  learnLimits,
  priceSaysMore,
  socialPage,
  websiteAddress,
} from "@relay/core/learn";
import { seesEveryChat } from "@relay/core/permissions";
import {
  and,
  CatalogInputError,
  createCatalogType,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  saveCatalogItem,
  schema,
  sql,
  storeFile,
} from "@relay/db";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { requireRoom } from "../../lib/plan";
import { chatsToLearnFrom, copyingChats } from "../agents/lessons";
import { requireSession } from "../auth/session";
import { readyMade } from "../automations/ready";
import { can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type BranchEnv, canIn, requireBranch, requirePermission } from "../contacts/shared";

/*
 * A business's first day (?branch=): the agent gets to know it from its website, files or notes.
 *   GET  /api/start             the latest reading, the agent, and what's done so far
 *   POST /api/start/learn       { kind: "website", url } or { kind: "text", text }
 *   POST /api/start/files       price lists, menus, brochures: PDF, Word, text or photos (multipart "file")
 *   POST /api/start/stop        stops the reading
 *   POST /api/start/services    { names } adds what was found to the catalogue
 * The reading itself is the worker's (queue "learn"); its row is what the screen follows. Starting one
 * also makes the branch's first agent when it has none.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const fileTypes: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  csv: "text/csv",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};
const active = ["queued", "reading", "thinking"] as const;
/** A reading with no sign of life for this long was lost (the worker or Redis went away). */
const LOST_MS = 3 * 60_000;

const learnBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("website"), url: z.string().trim().min(1, "Enter your website").max(500) }),
  z.object({
    kind: z.literal("text"),
    text: z
      .string()
      .trim()
      .min(20, "Write a little more, so there's something to answer from.")
      .max(learnLimits.textChars, "That's too long. Upload it as a file instead."),
  }),
]);

type Run = typeof schema.learnRun.$inferSelect;

/** A reading as the screen gets it. */
const view = (run: Run) => ({
  id: run.id,
  kind: run.kind,
  url: run.url,
  status: run.status,
  items: run.items.map(({ title, url, state }) => ({ title, url, state })),
  facts: run.facts,
  errorCode: run.errorCode,
  error: run.error,
  createdAt: run.createdAt,
});

/** The facts note when someone has changed it since it was written, else null. */
const editedNote = (run: Run | null, body: string | null | undefined) =>
  run?.factsText && body && body !== run.factsText ? body : null;

export function startRoutes(ctx: AppContext) {
  const app = new Hono<BranchEnv>();
  app.use(requireSession, requireOrg(ctx), requireBranch(ctx), requirePermission("agent.view"));
  const R = schema.learnRun;
  const A = schema.aiAgent;
  const K = schema.knowledgeSource;

  const here = <T extends { organizationId: typeof R.organizationId; branchId: typeof R.branchId }>(
    c: Context<BranchEnv>,
    t: T,
  ) => and(eq(t.organizationId, c.var.access.orgId), eq(t.branchId, c.var.branchId));

  async function latestRun(c: Context<BranchEnv>) {
    const [run] = await ctx.db.select().from(R).where(here(c, R)).orderBy(desc(R.createdAt)).limit(1);
    return run ?? null;
  }
  /** The latest one that worked: what the agent knows, even when a later try failed. */
  async function latestLearned(c: Context<BranchEnv>) {
    const [run] = await ctx.db
      .select()
      .from(R)
      .where(and(here(c, R), eq(R.status, "ready")))
      .orderBy(desc(R.createdAt))
      .limit(1);
    return run ?? null;
  }

  /** Whether there are enough old chats the agent could learn from, and nobody has started that yet. */
  async function oldChatsWaiting(c: Context<BranchEnv>): Promise<boolean> {
    if (!canIn(c, "agent.manage") || !seesEveryChat(c.var.access, c.var.branchId)) return false;
    const { orgId } = c.var.access;
    const LR = schema.chatLessonRun;
    const [done] = await ctx.db
      .select({ id: LR.id })
      .from(LR)
      .where(and(eq(LR.organizationId, orgId), eq(LR.branchId, c.var.branchId)))
      .limit(1);
    if (done || (await copyingChats(ctx.db, orgId, c.var.branchId)) !== null) return false;
    const { worthTrying } = lessonLimits;
    return (await chatsToLearnFrom(ctx.db, orgId, c.var.branchId, worthTrying)) >= worthTrying;
  }

  /** Ends readings that were lost, so nobody watches one for ever or is kept from starting again. */
  const endLost = (c: Context<BranchEnv>) =>
    ctx.db
      .update(R)
      .set({
        status: "failed",
        errorCode: "stopped",
        error: "This stopped before it finished. Try again.",
        finishedAt: new Date(),
      })
      .where(
        and(here(c, R), inArray(R.status, [...active]), lt(R.updatedAt, new Date(Date.now() - LOST_MS))),
      );

  app.get("/", async (c) => {
    await endLost(c);
    const [run, learned, agents, steps, channels, note] = await Promise.all([
      latestRun(c),
      latestLearned(c),
      ctx.db
        .select({ id: A.id, name: A.name, status: A.status, answerUnclaimed: A.answerUnclaimed })
        .from(A)
        .where(here(c, A as never))
        .orderBy(A.createdAt),
      ctx.db
        .select({ step: schema.startMilestone.step, at: schema.startMilestone.at })
        .from(schema.startMilestone)
        .where(eq(schema.startMilestone.organizationId, c.var.access.orgId)),
      ctx.db
        .selectDistinct({ type: schema.channelAccount.type })
        .from(schema.channelAccount)
        .where(
          and(
            eq(schema.channelAccount.organizationId, c.var.access.orgId),
            eq(schema.channelAccount.branchId, c.var.branchId),
            inArray(schema.channelAccount.type, ["whatsapp", "webchat"]),
            ne(schema.channelAccount.status, "disconnected"),
          ),
        ),
      ctx.db
        .select({ id: K.id, body: K.body })
        .from(K)
        .where(and(here(c, K as never), eq(K.kind, "text"), eq(K.title, factsTitle)))
        .orderBy(desc(K.createdAt))
        .limit(1),
    ]);
    const agent = agents.find((a) => a.id === run?.agentId) ?? agents[0] ?? null;
    const whatsapp = channels.some((ch) => ch.type === "whatsapp");
    // Only looked up while it could be the next step.
    const settingUp = agent && ["draft", "testing"].includes(agent.status) && whatsapp;
    const placed = { branchId: c.var.branchId };
    // After her first customer, what else Relay can do for them.
    const mayAutomate =
      whatsapp &&
      steps.some((s) => s.step === "live") &&
      steps.some((s) => s.step === "first_customer") &&
      can(c.var.access, "automations.manage", placed) &&
      can(c.var.access, "automations.publish", placed);
    return c.json({
      /** There are ready-made automations nobody has touched. */
      readyMade: mayAutomate
        ? (await readyMade(ctx, { orgId: c.var.access.orgId, ...placed }))
            .filter((r) => r.id !== "booking_reminders")
            .every((r) => r.state === "off")
        : false,
      oldChats: settingUp ? await oldChatsWaiting(c) : false,
      run: run ? view(run) : null,
      /** What she knew before `run`, when that one failed. */
      before: run?.status === "failed" && learned ? view(learned) : null,
      agent,
      /** The "Business facts" note, to correct what was learned. */
      factsSourceId: note[0]?.id ?? null,
      factsEdited: editedNote(run?.factsText ? run : learned, note[0]?.body),
      steps: Object.fromEntries(steps.map((s) => [s.step, s.at])),
      whatsapp,
      /** The branch has a chat on its website. */
      website: channels.some((ch) => ch.type === "webchat"),
      canManage: canIn(c, "agent.manage"),
      canCatalogue: can(c.var.access, "catalogue.manage", { branchId: c.var.branchId }),
    });
  });

  // ------------------------------------------------------------------ starting a reading

  /** Null when one may start now, else why not. */
  async function mayStart(c: Context<BranchEnv>): Promise<Response | null> {
    if (!canIn(c, "agent.manage")) return fail(c, 403, "forbidden");
    await endLost(c);
    const [today] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(R)
      .where(
        and(
          eq(R.organizationId, c.var.access.orgId),
          gte(R.createdAt, new Date(Date.now() - 24 * 3_600_000)),
        ),
      );
    if ((today?.n ?? 0) >= learnLimits.runsPerDay)
      return fail(c, 429, "too_many", "You've done this many times today. Try again tomorrow.");
    return null;
  }

  /** The branch's first agent, made now when there is none. */
  async function agentFor(c: Context<BranchEnv>): Promise<string | Response> {
    const [known] = await ctx.db
      .select({ id: A.id })
      .from(A)
      .where(here(c, A as never))
      .orderBy(A.createdAt)
      .limit(1);
    if (known) return known.id;
    const room = await requireRoom(c, ctx, c.var.access.orgId, "aiAgents");
    if (room) return room;
    const id = newId("aiAgent");
    await ctx.db.insert(A).values({
      id,
      organizationId: c.var.access.orgId,
      branchId: c.var.branchId,
      createdByUserId: c.var.access.userId,
      ...agentSettingsSchema.parse({ name: "Mira", handoff: {} }),
    });
    return id;
  }

  async function begin(c: Context<BranchEnv>, kind: LearnKind, url: string | null, items: LearnItem[]) {
    const agentId = await agentFor(c);
    if (typeof agentId !== "string") return agentId;
    const id = newId("learnRun");
    try {
      await ctx.db.insert(R).values({
        id,
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        agentId,
        kind,
        url,
        items,
        createdByUserId: c.var.access.userId,
      });
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      // Two clicks, or a second tab: the first one is already on it.
      if (e.code === "23505" || e.cause?.code === "23505")
        return fail(c, 409, "already_reading", "It's already reading. Wait for it to finish.");
      throw err;
    }
    await enqueue(
      ctx.queues.learn,
      "learn",
      { runId: id },
      { jobId: id, attempts: 2, removeOnComplete: true, removeOnFail: 100 },
    );
    return c.json({ run: { id } }, 201);
  }

  app.post("/learn", async (c) => {
    const no = await mayStart(c);
    if (no) return no;
    const parsed = await parseBody(c, learnBody);
    if ("error" in parsed) return parsed.error;
    if (parsed.data.kind === "website") {
      const url = websiteAddress(parsed.data.url);
      if (!url)
        return fail(c, 422, "bad_address", "That doesn't look like a website. Try something like lumen.com.");
      const social = socialPage(url);
      if (social)
        return fail(
          c,
          422,
          "social_page",
          `${social} doesn't let us read its pages. Use your own website, or tell Mira about your business instead.`,
        );
      return begin(c, "website", url, []);
    }
    const [source] = await ctx.db
      .insert(K)
      .values({
        id: newId("knowledgeSource"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        createdByUserId: c.var.access.userId,
        kind: "text",
        title: "About the business",
        body: parsed.data.text,
      })
      .returning();
    if (!source) return fail(c, 500, "not_saved");
    return begin(c, "text", null, [{ title: source.title, sourceId: source.id, state: "waiting" }]);
  });

  app.post("/files", async (c) => {
    const no = await mayStart(c);
    if (no) return no;
    const form = await c.req.parseBody({ all: true }).catch(() => null);
    const raw = form?.file;
    const files = (Array.isArray(raw) ? raw : [raw]).filter((f): f is File => f instanceof File);
    if (!files.length) return fail(c, 422, "file_required", "Choose a file.");
    if (files.length > learnLimits.files)
      return fail(c, 422, "too_many_files", `Choose up to ${learnLimits.files} files at a time.`);
    const typeOf = (f: File) => fileTypes[f.name.split(".").pop()?.toLowerCase() ?? ""];
    // Everything is checked before anything is stored.
    for (const f of files) {
      if (!typeOf(f))
        return fail(c, 415, "unsupported_file", `${f.name}: use a PDF, Word, text file or photo.`);
      if (f.size > MAX_FILE_BYTES)
        return fail(c, 413, "file_too_large", `${f.name}: files can be up to 20 MB.`);
    }
    const items: LearnItem[] = [];
    for (const f of files) {
      const { file } = await storeFile(ctx.db, fileStorage(), {
        organizationId: c.var.access.orgId,
        bytes: new Uint8Array(await f.arrayBuffer()),
        mimeType: typeOf(f) as string,
        newId: () => newId("storedFile"),
        quota: "enforce",
      });
      const name = f.name.slice(0, 200);
      const [source] = await ctx.db
        .insert(K)
        .values({
          id: newId("knowledgeSource"),
          organizationId: c.var.access.orgId,
          branchId: c.var.branchId,
          createdByUserId: c.var.access.userId,
          kind: "file",
          title: name.replace(/\.[^.]+$/, ""),
          fileId: file.id,
          fileName: name,
        })
        .returning();
      if (source) items.push({ title: name, sourceId: source.id, state: "waiting" });
    }
    return begin(c, "files", null, items);
  });

  app.post("/stop", async (c) => {
    if (!canIn(c, "agent.manage")) return fail(c, 403, "forbidden");
    await ctx.db
      .update(R)
      .set({
        status: "failed",
        errorCode: "stopped",
        error: "You stopped this.",
        updatedAt: new Date(),
        finishedAt: new Date(),
      })
      .where(and(here(c, R), inArray(R.status, [...active])));
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ what was found → the catalogue

  app.post("/services", async (c) => {
    if (!can(c.var.access, "catalogue.manage", { branchId: c.var.branchId }))
      return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({
        names: z
          .array(z.string())
          .min(1, "Pick at least one.")
          .max(learnLimits.services * 3),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const run = await latestLearned(c);
    const facts = run?.facts;
    if (!run || !facts?.services) return fail(c, 404, "not_found");
    const orgId = c.var.access.orgId;
    const wanted = facts.services.filter((s) => !s.itemId && parsed.data.names.includes(s.name));
    const typeId = await typeFor(c, orgId, facts.sells);
    if (typeof typeId !== "string") return typeId;
    const currency = await catalogueCurrency(c, orgId, facts);

    let added = 0;
    for (const s of wanted) {
      try {
        const item = await saveCatalogItem(ctx.db, {
          organizationId: orgId,
          branchId: c.var.branchId,
          userId: c.var.access.userId,
          source: "website",
          newId: (kind) => newId(kind),
          input: {
            typeId,
            title: s.name,
            // "From AED 350" isn't one price: it's said in words, and the item stays "price on request".
            // "AED 299 a month" is, but the month has to be said as well.
            description:
              s.priceText && (s.price === null || priceSaysMore(s.priceText)) ? `Price: ${s.priceText}` : "",
            attributes: {},
            status: "active",
            tags: [],
            variants: [
              {
                title: "",
                price: s.price,
                currency: s.currency ?? currency,
                options: {},
                available: true,
                bookable: false,
                durationMinutes: s.durationMinutes,
              },
            ],
          },
        });
        s.itemId = item.id;
        added++;
      } catch (err) {
        if (!(err instanceof CatalogInputError)) throw err;
      }
    }
    await ctx.db.update(R).set({ facts }).where(eq(R.id, run.id));
    if (added)
      await enqueue(
        ctx.queues.catalog,
        "embed",
        { organizationId: orgId, branchId: c.var.branchId },
        {
          jobId: `embed_${c.var.branchId}_${Math.floor(Date.now() / 10_000)}`,
          delay: 1_000,
          attempts: 3,
          removeOnComplete: true,
        },
      );
    return c.json({ added });
  });

  /** The type these go under: the company's own of that kind, else one made from the ready-made ones. */
  async function typeFor(c: Context<BranchEnv>, orgId: string, sells: BusinessFacts["sells"]) {
    const T = schema.catalogType;
    const types = await ctx.db
      .select({ id: T.id, kind: T.kind, template: T.template })
      .from(T)
      .where(and(eq(T.organizationId, orgId), isNull(T.archivedAt)))
      .orderBy(T.position);
    const kind = sells === "service" ? "service" : "product";
    const known = types.find((t) => t.template === sells) ?? types.find((t) => t.kind === kind);
    if (known) return known.id;
    if (!can(c.var.access, "catalogue.types"))
      return fail(c, 403, "forbidden", "Ask an owner or admin to set up the catalogue first.");
    const names = { service: "Service", product: "Product", menu_item: "Menu item" };
    const type = await createCatalogType(ctx.db, {
      organizationId: orgId,
      name: names[sells],
      kind,
      template: sells,
      newId: (k) => newId(k),
    });
    return type.id;
  }

  /** The catalogue's currency, set from what was read (or where the branch is) when nobody has yet. */
  async function catalogueCurrency(c: Context<BranchEnv>, orgId: string, facts: BusinessFacts) {
    const S = schema.organizationSettings;
    const [settings] = await ctx.db.select({ catalog: S.catalog }).from(S).where(eq(S.organizationId, orgId));
    if (settings?.catalog?.currency) return settings.catalog.currency;
    const [branch] = await ctx.db
      .select({ timezone: schema.branch.timezone })
      .from(schema.branch)
      .where(eq(schema.branch.id, c.var.branchId));
    const currency =
      facts.services?.find((s) => s.currency)?.currency ?? currencyFor(branch?.timezone ?? "UTC");
    await ctx.db
      .insert(S)
      .values({ organizationId: orgId, catalog: { currency } })
      .onConflictDoUpdate({
        target: S.organizationId,
        set: { catalog: sql`${S.catalog} || ${JSON.stringify({ currency })}::jsonb`, updatedAt: new Date() },
      });
    return currency;
  }

  return app;
}
