import { randomUUID } from "node:crypto";
import { costMicros, type ModelCaller, type ModelResponse, readProfile, readServices } from "@relay/agent";
import { newId } from "@relay/core";
import { agentStarters } from "@relay/core/agents";
import { defaultBookingSettings } from "@relay/core/bookings";
import {
  addFacts,
  type BusinessFacts,
  checkProfile,
  checkServices,
  factsNote,
  factsTitle,
  type LearnErrorCode,
  type LearnItem,
  type LearnText,
  learnLimits,
} from "@relay/core/learn";
import {
  and,
  type createDb,
  desc,
  eq,
  inArray,
  ne,
  reachedStep,
  recordAiUsage,
  schema,
  sql,
} from "@relay/db";
import { reportError } from "@relay/errors";
import type { QuestionAsker } from "./check-answers";
import { type FetchedPage, fetchPage, footerText, PageError, textOfPage } from "./extract";
import type { KnowledgeProcessor } from "./knowledge";
import { choosePages, linksIn, type PageLink, readRobots, sitemapLinks, structuredDetails } from "./site";

/*
 * Getting to know a business (queue "learn", job id the run's id). Its website, files or notes are read
 * and saved as knowledge as they come in, so the agent can answer from them straight away. Then the
 * facts are worked out in two parts: who they are and what customers ask first (a few seconds, enough
 * to start chatting), then the price list. The run's row is updated all along: it is what people watch.
 *
 * Running it again after a crash starts over and lands in the same place: pages are kept once per
 * address, and the agent's job is only written while it has none.
 */

type Db = ReturnType<typeof createDb>["db"];
type Run = typeof schema.learnRun.$inferSelect;
export type LearnJob = { runId: string };

const READ_BUDGET_MS = 45_000;
const AT_ONCE = 4;
/** A slow page isn't worth waiting for: there are others. */
const PAGE_MS = 8_000;
/** How long people wait for the questions to be tried. */
const TRY_MS = 6_000;
/** Less than this in total isn't a website anyone can answer from. */
const MIN_CHARS = 250;

/** Words for each way it can go wrong. */
const problems: Record<LearnErrorCode, string> = {
  not_found: "We couldn't find that website. Check the address and try again.",
  blocked: "That website doesn't let us read it.",
  unreachable: "That website didn't answer. It may be down right now.",
  not_a_page: "That address isn't a web page.",
  no_text:
    "We opened the website but found almost no words to read. Some sites only show their text inside a browser.",
  ai_failed: "Everything was read, but we couldn't sum it up. You can still try the chat.",
  stopped: "This stopped before it finished. Try again.",
};

class LearnProblem extends Error {
  constructor(readonly code: LearnErrorCode) {
    super(problems[code]);
  }
}

/** The run was stopped or replaced while we worked: leave quietly. */
class Stopped extends Error {}

export type LearnDeps = {
  db: Db;
  callModel: ModelCaller | null;
  /** In the order to try them. */
  models: string[];
  index: KnowledgeProcessor;
  /** Tries a question on the new agent (see check-answers.ts). */
  ask?: QuestionAsker | null;
  /** Tests read from a local server. */
  fetchPage?: typeof fetchPage;
  readRobots?: typeof readRobots;
  sitemapLinks?: typeof sitemapLinks;
};

export function createLearnProcessor(deps: LearnDeps) {
  const { db } = deps;
  const R = schema.learnRun;
  const K = schema.knowledgeSource;
  const get = deps.fetchPage ?? fetchPage;

  return async (job: { data: LearnJob }) => {
    const [run] = await db.select().from(R).where(eq(R.id, job.data.runId));
    if (!run || !["queued", "reading", "thinking"].includes(run.status)) return;
    try {
      await learn(run);
    } catch (err) {
      if (err instanceof Stopped) return;
      const code: LearnErrorCode = err instanceof LearnProblem ? err.code : "stopped";
      if (!(err instanceof LearnProblem))
        reportError(err, { area: "getting to know a business", orgId: run.organizationId });
      await db
        .update(R)
        .set({
          status: "failed",
          errorCode: code,
          error: problems[code],
          updatedAt: new Date(),
          finishedAt: new Date(),
        })
        .where(and(eq(R.id, run.id), inArray(R.status, ["queued", "reading", "thinking"])));
    }
  };

  async function save(run: Run, set: Partial<typeof R.$inferInsert>) {
    const rows = await db
      .update(R)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(R.id, run.id), inArray(R.status, ["queued", "reading", "thinking"])))
      .returning({ id: R.id });
    if (!rows.length) throw new Stopped();
  }

  async function learn(run: Run) {
    await save(run, { status: "reading" });
    const pages = run.kind === "website" ? await readWebsite(run) : await readSaved(run);
    if (pages.reduce((n, p) => n + p.text.length, 0) < (run.kind === "website" ? MIN_CHARS : 20))
      throw new LearnProblem("no_text");
    await save(run, { status: "thinking" });
    await workOut(run, pages);
    await save(run, { status: "ready", finishedAt: new Date() });
    await reachedStep(db, run.organizationId, "learned");
  }

  // ------------------------------------------------------------------ reading

  /** Files and notes: already saved as knowledge, so read and index each one. */
  async function readSaved(run: Run): Promise<LearnText[]> {
    const items: LearnItem[] = run.items.map((i) => ({ ...i, state: "waiting" }));
    const pages: LearnText[] = [];
    for (const item of items) {
      item.state = "reading";
      await save(run, { items });
      const [source] = item.sourceId ? await db.select().from(K).where(eq(K.id, item.sourceId)) : [];
      const read = source
        ? await deps.index({ data: { sourceId: source.id, revision: source.revision } })
        : null;
      item.state = read ? "read" : "skipped";
      if (read) pages.push({ title: item.title, text: read.text });
      await save(run, { items });
    }
    return pages;
  }

  async function readWebsite(run: Run): Promise<LearnText[]> {
    const stop = AbortSignal.timeout(READ_BUDGET_MS);
    const home = await firstPage(run.url ?? "", stop);
    const robots = await (deps.readRobots ?? readRobots)(home.url, stop);
    if (!robots.allowed(home.url)) throw new LearnProblem("blocked");

    const html = home.kind === "html" ? home.body : "";
    const first = await textOfPage(home);
    // What is usually only in the footer or behind the page: hours, address, phone.
    const details = [structuredDetails(html), footerText(html)].filter(Boolean).join("\n").slice(0, 6_000);
    const homeText = [first.text, details].filter(Boolean).join("\n\n");

    const links = [
      ...linksIn(html, home.url),
      ...(await (deps.sitemapLinks ?? sitemapLinks)(home.url, robots, stop)),
    ];
    const chosen = choosePages(links, home.url, robots, learnLimits.pages - 1);
    const items: LearnItem[] = [
      { title: first.title, url: home.url.toString(), state: "reading" },
      ...chosen.map((l): LearnItem => ({ title: l.label || nameOf(l), url: l.url, state: "waiting" })),
    ];
    await save(run, { items });

    // The row is written by one update at a time, always with the latest list.
    let writing = Promise.resolve();
    let stopped = false;
    const show = () => {
      writing = writing
        .then(() => save(run, { items }))
        .catch((err) => {
          if (!(err instanceof Stopped)) throw err;
          stopped = true;
        });
      return writing;
    };

    const pages: (LearnText | null)[] = items.map(() => null);
    const take = async (i: number, title: string, text: string) => {
      const item = items[i] as LearnItem;
      item.title = title.slice(0, 120) || item.title;
      const sourceId = text.trim() ? await keepPage(run, item.url as string, item.title, text) : null;
      item.state = sourceId ? "read" : "skipped";
      if (sourceId) {
        item.sourceId = sourceId;
        pages[i] = { title: item.title, url: item.url, text };
      }
      await show();
    };
    await take(0, first.title, homeText);

    let next = 1;
    const seen = new Set([homeText.slice(0, 2_000)]);
    const reader = async () => {
      while (next < items.length && !stopped) {
        const i = next++;
        const item = items[i] as LearnItem;
        if (stop.aborted) {
          item.state = "skipped";
          continue;
        }
        item.state = "reading";
        await show();
        try {
          const page = await get(item.url as string, {
            signal: AbortSignal.any([stop, AbortSignal.timeout(PAGE_MS)]),
          });
          const { title, text } = await textOfPage(page);
          const more = page.kind === "html" ? structuredDetails(page.body) : "";
          const whole = [text, more].filter(Boolean).join("\n\n");
          // The same page under two addresses (or a site that answers every address with its first page).
          const repeat = seen.has(whole.slice(0, 2_000));
          seen.add(whole.slice(0, 2_000));
          await take(i, title, repeat ? "" : whole);
        } catch {
          // One page that can't be read doesn't stop the rest.
          item.state = "skipped";
          await show();
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, reader));
    await show();
    if (stopped) throw new Stopped();
    return pages.filter((p): p is LearnText => !!p);
  }

  /** The address given, or its www / http version when that is the one that answers. */
  async function firstPage(address: string, signal: AbortSignal): Promise<FetchedPage> {
    const url = new URL(address);
    const tries = [url.toString()];
    const other = new URL(url);
    other.hostname = url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`;
    tries.push(other.toString());
    if (url.protocol === "https:") tries.push(url.toString().replace(/^https:/, "http:"));
    let problem: LearnErrorCode = "unreachable";
    for (const [i, attempt] of tries.entries()) {
      try {
        return await get(attempt, { signal });
      } catch (err) {
        if (i === 0) problem = problemOf(err);
        // The site itself answered: another spelling of its address won't change that.
        if (err instanceof PageError) throw new LearnProblem(problemOf(err));
      }
    }
    throw new LearnProblem(problem);
  }

  /** Saves a page as knowledge (once per address) and indexes it. Returns the source's id, or null. */
  async function keepPage(run: Run, url: string, title: string, text: string): Promise<string | null> {
    const [known] = await db
      .select({ id: K.id })
      .from(K)
      .where(and(eq(K.branchId, run.branchId), eq(K.kind, "website"), eq(K.url, url)))
      .limit(1);
    const [source] = known
      ? await db
          .update(K)
          .set({ status: "queued", error: null, revision: sql`${K.revision} + 1`, updatedAt: new Date() })
          .where(eq(K.id, known.id))
          .returning()
      : await db
          .insert(K)
          .values({
            id: newId("knowledgeSource"),
            organizationId: run.organizationId,
            branchId: run.branchId,
            createdByUserId: run.createdByUserId,
            kind: "website",
            title,
            url,
          })
          .returning();
    if (!source) return null;
    const done = await deps.index(
      { data: { sourceId: source.id, revision: source.revision } },
      { title, text },
    );
    return done ? source.id : null;
  }

  // ------------------------------------------------------------------ working out the facts

  async function workOut(run: Run, pages: LearnText[]) {
    const [org] = await db
      .select({ name: schema.organization.name })
      .from(schema.organization)
      .where(eq(schema.organization.id, run.organizationId));
    const businessName = org?.name ?? "the business";
    if (!deps.callModel) {
      await giveJob(run, "front_desk");
      throw new LearnProblem("ai_failed");
    }
    const [settings] = await db
      .select({ catalog: schema.organizationSettings.catalog })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.organizationId, run.organizationId));
    const q = { models: deps.models, businessName, pages };
    const count = (r: ModelResponse) =>
      recordAiUsage(db, {
        id: newId("aiUsage"),
        organizationId: run.organizationId,
        branchId: run.branchId,
        agentId: run.agentId,
        stepKey: `learn:${run.id}:${randomUUID()}`,
        kind: "learn",
        model: r.model,
        inputTokens: r.usage.inputTokens,
        cachedTokens: r.usage.cachedTokens,
        outputTokens: r.usage.outputTokens,
        costMicros: costMicros(r.model, r.usage),
        latencyMs: r.latencyMs,
      });
    const failed = (part: string) => (err: unknown) => {
      reportError(err, { area: "getting to know a business", orgId: run.organizationId, group: part });
      return null;
    };
    // Both at once: the price list is the slow one, and it isn't needed to start chatting.
    const listing = readServices(deps.callModel, q, count).catch(failed("services"));
    const profile = await readProfile(deps.callModel, q, count).catch(failed("profile"));
    if (!profile) {
      await listing;
      await giveJob(run, "front_desk");
      throw new LearnProblem("ai_failed");
    }
    const before = await knownBefore(run);
    const facts = addFacts(before, { ...checkProfile(profile, pages), services: null, tried: false });
    await giveJob(run, facts.job);
    await giveHours(run, facts);
    // Shown while the rest is worked out.
    await save(run, { facts });
    let note = await keepNote(run, factsNote(businessName, facts));
    await tryQuestions(run, facts);
    facts.tried = true;
    await save(run, { facts, factsText: note });

    const services = await listing;
    facts.services =
      addFacts(
        before,
        {
          ...facts,
          services: services ? checkServices(services, pages, settings?.catalog?.currency ?? null) : [],
        },
        // When the price list couldn't be worked out, what was known stays.
        new Set(services ? pages.map((p) => p.url ?? p.title) : []),
      ).services ?? [];
    note = await keepNote(run, factsNote(businessName, facts), note);
    await save(run, { facts, factsText: note });
  }

  /** What an earlier reading found, unless this is the same website again (which starts afresh). */
  async function knownBefore(run: Run): Promise<BusinessFacts | null> {
    const [before] = await db
      .select({ facts: R.facts, url: R.url })
      .from(R)
      .where(and(eq(R.branchId, run.branchId), ne(R.id, run.id), eq(R.status, "ready")))
      .orderBy(desc(R.createdAt))
      .limit(1);
    if (!before?.facts || (run.url && before.url === run.url)) return null;
    return before.facts;
  }

  /**
   * Tries every question on the agent before anyone sees it. The ones she answers are suggested, also
   * when the reading thought they were missing. Of those, the ones she really can't are offered to be
   * taught. One that should have an answer but didn't get a good one is simply left out.
   */
  async function tryQuestions(run: Run, facts: BusinessFacts) {
    const { ask } = deps;
    const agentId = run.agentId;
    if (!ask || !agentId) return;
    const all = [...facts.questions, ...facts.missing];
    const answered = await Promise.all(
      all.map((q) =>
        Promise.race([
          ask(agentId, q).then((r) => r.answered),
          new Promise<null>((r) => setTimeout(r, TRY_MS, null).unref()),
        ])
          .catch(() => null)
          // Couldn't be tried, or not in time: believe what the reading said.
          .then((answered) => answered ?? facts.questions.includes(q)),
      ),
    );
    const known = all.filter((_, i) => answered[i]);
    const unknown = all.filter((q, i) => !answered[i] && !facts.questions.includes(q));
    facts.questions = known.slice(0, 5);
    facts.missing = unknown.slice(0, 3);
  }

  /** Writes the agent's job while it has none. What someone wrote themselves is never touched. */
  async function giveJob(run: Run, job: BusinessFacts["job"]) {
    const starter = agentStarters.find((s) => s.id === job) ?? agentStarters[0];
    if (!run.agentId) return;
    const A = schema.aiAgent;
    await db
      .update(A)
      .set({ role: starter.role, instructions: starter.instructions, updatedAt: new Date() })
      .where(
        and(
          eq(A.id, run.agentId),
          eq(A.organizationId, run.organizationId),
          eq(A.role, ""),
          eq(A.instructions, ""),
        ),
      );
  }

  /** Opening hours go into booking settings when nobody has set them. Bookings stay switched off. */
  async function giveHours(run: Run, facts: BusinessFacts) {
    if (!facts.hours.length) return;
    await db
      .insert(schema.bookingSetting)
      .values({
        ...defaultBookingSettings,
        organizationId: run.organizationId,
        branchId: run.branchId,
        hours: facts.hours,
      })
      .onConflictDoNothing();
  }

  /**
   * Saves the "Business facts" note and returns its text, or null when it was left alone: once someone
   * has edited the note it's theirs, and a later reading doesn't replace it.
   */
  async function keepNote(run: Run, body: string, mine: string | null = null): Promise<string | null> {
    const [note] = await db
      .select()
      .from(K)
      .where(and(eq(K.branchId, run.branchId), eq(K.kind, "text"), eq(K.title, factsTitle)))
      .orderBy(desc(K.createdAt))
      .limit(1);
    if (note) {
      const [before] = await db
        .select({ text: schema.learnRun.factsText })
        .from(R)
        .where(and(eq(R.branchId, run.branchId), ne(R.id, run.id), sql`${R.factsText} is not null`))
        .orderBy(desc(R.createdAt))
        .limit(1);
      if (note.body !== mine && note.body !== before?.text) return null;
    }
    const [saved] = note
      ? await db
          .update(K)
          .set({ body, status: "queued", revision: sql`${K.revision} + 1`, updatedAt: new Date() })
          .where(eq(K.id, note.id))
          .returning()
      : await db
          .insert(K)
          .values({
            id: newId("knowledgeSource"),
            organizationId: run.organizationId,
            branchId: run.branchId,
            createdByUserId: run.createdByUserId,
            kind: "text",
            title: factsTitle,
            body,
          })
          .returning();
    if (saved) await deps.index({ data: { sourceId: saved.id, revision: saved.revision } });
    return body;
  }
}

function problemOf(err: unknown): LearnErrorCode {
  if (err instanceof PageError) {
    if (err.status === 404 || err.status === 410) return "not_found";
    if (err.status && [401, 403, 406, 429, 451, 503].includes(err.status)) return "blocked";
    return err.status ? "unreachable" : "not_a_page";
  }
  const e = err as { code?: string; message?: string; cause?: { code?: string } };
  const code = e.code ?? e.cause?.code ?? "";
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(code) || /public internet|web address/i.test(e.message ?? ""))
    return "not_found";
  return "unreachable";
}

/** "teeth whitening" from ".../teeth-whitening/", until the page's own title is known. */
function nameOf(link: PageLink): string {
  const last = new URL(link.url).pathname.split("/").filter(Boolean).at(-1) ?? "Page";
  let words = last;
  try {
    words = decodeURIComponent(last);
  } catch {
    // Keep it as written.
  }
  words = words
    .replace(/\.(html?|php|aspx?|pdf)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Page";
}
