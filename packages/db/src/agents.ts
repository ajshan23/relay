import { withinAgentHours } from "@relay/core/agents";
import { isOpenAt } from "@relay/core/bookings";
import { factsTitle } from "@relay/core/learn";
import { sql } from "drizzle-orm";
import { bookingSettingsOf } from "./bookings";
import type { Db } from "./client";
import type { DbOrTx } from "./executor";
import { sqlExecutor } from "./executor";
import { type aiAgent, aiUsage } from "./schema/agents";

/*
 * Shared AI-agent data helpers for the API (Try panel) and the worker (live chats): knowledge search,
 * usage rows and the monthly credit balance.
 */

export type KnowledgeSearchHit = {
  chunkId: string;
  sourceId: string;
  /** "qa" is an answer the team wrote or approved. */
  kind: string;
  title: string;
  content: string;
};

/** Ranks the team's own answers above anything the two rankings can add up to (2/61 at most). */
const TEAM_FIRST = 50;
/** The "Business facts" note comes after those, and still above every page. */
const FACTS_FIRST = 33;
/** It covers everything at once, so it scores lower: 0.23-0.45 when it has the answer, under 0.22 when not. */
const FACTS_SIMILARITY = 0.22;
/** An answer to the question asked scores 0.35-0.7. One about something else does no harm: it's extra. */
const TEAM_SIMILARITY = 0.32;

/**
 * Hybrid search over a branch's knowledge: full-text (always) and, when an embedding of the query is
 * given, meaning. The two rankings are fused (reciprocal rank) in SQL; the best `limit` pieces return,
 * after up to two of the team's own answers and the "Business facts" note when they are about the question.
 */
export async function searchKnowledge(
  db: DbOrTx,
  opts: {
    orgId: string;
    branchId: string;
    terms: string | null;
    embedding: number[] | null;
    limit?: number;
    /** Meaning matches below this cosine similarity are dropped (unrelated pieces score about 0.1-0.25). */
    minSimilarity?: number;
  },
): Promise<KnowledgeSearchHit[]> {
  const limit = opts.limit ?? 5;
  if (!opts.terms && !opts.embedding) return [];
  const q = sqlExecutor(db);
  const params: unknown[] = [opts.orgId, opts.branchId, limit];
  const parts: string[] = [];
  let more = "0";
  if (opts.terms) {
    params.push(opts.terms);
    parts.push(`select c.id, row_number() over (order by ts_rank(c.tsv, q) desc) as r
      from knowledge_chunk c, to_tsquery('simple', $${params.length}) q
      where c.organization_id = $1 and c.branch_id = $2 and c.tsv @@ q
      order by ts_rank(c.tsv, q) desc limit 20`);
  }
  if (opts.embedding) {
    params.push(`[${opts.embedding.join(",")}]`);
    parts.push(`select c.id, row_number() over (order by c.embedding <=> $${params.length}::vector) as r
      from knowledge_chunk c
      where c.organization_id = $1 and c.branch_id = $2 and c.embedding is not null
        and 1 - (c.embedding <=> $${params.length}::vector) >= ${Number(opts.minSimilarity ?? 0.3)}
      order by c.embedding <=> $${params.length}::vector limit 20`);
    // The team's closest answers always get a place, on top of the limit: many pages naming the same
    // thing would otherwise push out the one answer someone took the trouble to write.
    more = `(select count(*)::int from l${parts.length}) + (select count(*)::int from l${parts.length + 1})`;
    parts.push(`select c.id, row_number() over (order by c.embedding <=> $${params.length}::vector) - ${TEAM_FIRST} as r
      from knowledge_chunk c
      join knowledge_source s on s.id = c.source_id and s.kind = 'qa' and s.status = 'ready'
      where c.organization_id = $1 and c.branch_id = $2 and c.embedding is not null
        and 1 - (c.embedding <=> $${params.length}::vector) >= ${TEAM_SIMILARITY}
      order by c.embedding <=> $${params.length}::vector limit 2`);
    // So does the note owners are told she answers from. It says what a page often leaves in pieces: which
    // plan a price is for, and whether it is only for paying yearly.
    parts.push(`select c.id, row_number() over (order by c.embedding <=> $${params.length}::vector) - ${FACTS_FIRST} as r
      from knowledge_chunk c
      join knowledge_source s on s.id = c.source_id and s.kind = 'text' and s.title = '${factsTitle}' and s.status = 'ready'
      where c.organization_id = $1 and c.branch_id = $2 and c.embedding is not null
        and 1 - (c.embedding <=> $${params.length}::vector) >= ${FACTS_SIMILARITY}
      order by c.embedding <=> $${params.length}::vector limit 1`);
  }
  const ranked = parts.map((p, i) => `l${i} as (${p})`).join(",\n");
  const union = parts.map((_, i) => `select id, 1.0 / (60 + r) as s from l${i}`).join(" union all ");
  const rows = await q.query<{ id: string; source_id: string; kind: string; title: string; content: string }>(
    `with ${ranked},
      fused as (select id, sum(s) as score from (${union}) u group by id order by score desc limit $3::int + ${more})
     select c.id, c.source_id, s.kind, s.title, c.content
       from fused f join knowledge_chunk c on c.id = f.id join knowledge_source s on s.id = c.source_id
      where s.status = 'ready'
      order by f.score desc`,
    params,
  );
  return rows.map((r) => ({
    chunkId: r.id,
    sourceId: r.source_id,
    kind: r.kind,
    title: r.title,
    content: r.content,
  }));
}

export type UsageRow = typeof aiUsage.$inferInsert;

/** Records one model call. The step key is unique, so a replayed step never counts twice. */
export async function recordAiUsage(db: DbOrTx, row: UsageRow): Promise<void> {
  await db.insert(aiUsage).values(row).onConflictDoNothing({ target: aiUsage.stepKey });
}

/** Embeddings as Postgres vector literals. */
export const vectorLiteral = (v: number[]) => sql`${`[${v.join(",")}]`}::vector`;

/**
 * Whether a live agent takes new chats at this moment: inside its own hours, or, when it only covers
 * for a closed business, outside the opening hours in Booking settings.
 */
export async function agentOnDuty(
  db: Db,
  agent: Pick<typeof aiAgent.$inferSelect, "organizationId" | "branchId" | "hours" | "afterHours">,
  now = new Date(),
): Promise<boolean> {
  if (!agent.afterHours) return withinAgentHours(agent.hours, now);
  return !isOpenAt(await bookingSettingsOf(db, agent.organizationId, agent.branchId), now);
}
