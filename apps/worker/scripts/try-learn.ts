import { createEmbedder, createModelCaller, createTextPhotoReader, learnModels } from "@relay/agent";
import { newId } from "@relay/core";
import { websiteAddress } from "@relay/core/learn";
import { createDb, eq, schema } from "@relay/db";
import { createQuestionAsker } from "../src/agent/check-answers";
import { createKnowledgeProcessor } from "../src/agent/knowledge";
import { createLearnProcessor } from "../src/agent/learn";

/*
 * Reads real websites the way a new customer's is read, on a LOCAL database, and prints what was
 * learned so prices and hours can be checked against the site by hand:
 *   DATABASE_URL=… OPENAI_API_KEY=… pnpm --filter @relay/worker try-learn lumen.example other.example
 * With --ask the agent also answers the suggested and the missing questions.
 */

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Only runs on a local database.");
const { db, sql } = createDb(url, { max: 10 });
const ask = process.argv.includes("--ask");
const embed = createEmbedder();
const callModel = createModelCaller();
const index = createKnowledgeProcessor({
  db,
  storage: { get: async () => new Uint8Array() } as never,
  embed,
  readPhoto: createTextPhotoReader(),
});
const asker = createQuestionAsker({ db, callModel, embed });
const learn = createLearnProcessor({ db, callModel, models: learnModels(), index, ask: asker });

async function one(site: string) {
  const T = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const org = `org_learn_${T}`;
  const branch = `br_learn_${T}`;
  const name = site.replace(/^https?:\/\//, "").split("/")[0] as string;
  await db.insert(schema.organization).values({ id: org, name, slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  const agentId = newId("aiAgent");
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    handoff: { when: "", assignToUserId: null, message: "" },
  });
  const id = newId("learnRun");
  await db.insert(schema.learnRun).values({
    id,
    organizationId: org,
    branchId: branch,
    agentId,
    kind: "website",
    url: websiteAddress(site),
  });
  const started = Date.now();
  let chat = 0;
  const watch = setInterval(async () => {
    const [r] = await db
      .select({ facts: schema.learnRun.facts })
      .from(schema.learnRun)
      .where(eq(schema.learnRun.id, id));
    if (r?.facts && !chat) chat = Date.now() - started;
  }, 300);
  await learn({ data: { runId: id } });
  clearInterval(watch);
  const [run] = await db.select().from(schema.learnRun).where(eq(schema.learnRun.id, id));
  const usage = await db.select().from(schema.aiUsage).where(eq(schema.aiUsage.organizationId, org));
  const cost = usage.reduce((n, u) => n + u.costMicros, 0) / 1_000_000;
  const seconds = (ms: number) => (ms / 1000).toFixed(1);
  console.log(
    `\n=== ${site} · ${run?.status}${run?.error ? ` (${run.errorCode}: ${run.error})` : ""} · chat ready ${seconds(chat)} s, all ${seconds(Date.now() - started)} s · $${cost.toFixed(4)} · ${org}`,
  );
  for (const i of run?.items ?? []) console.log(`  ${i.state.padEnd(8)} ${i.url}`);
  const f = run?.facts;
  if (!f) return;
  console.log(`  ${f.summary}\n  hours: ${f.hoursText} → ${JSON.stringify(f.hours)}`);
  console.log(`  address: ${f.address}\n  phone: ${f.phone}  sells: ${f.sells}  job: ${f.job}`);
  for (const s of f.services ?? [])
    console.log(
      `  - ${s.name} | ${s.price ?? "–"} | ${s.priceText ?? ""} | ${s.currency ?? ""} | ${s.durationMinutes ?? ""} | ${s.source}`,
    );
  console.log(`  asks: ${f.questions.join(" / ")}\n  missing: ${f.missing.join(" / ")}`);
  if (!ask) return;
  const answers = await Promise.all(
    [...f.questions, ...f.missing].map(async (q) => {
      const r = await asker(agentId, q);
      return `  Q ${q}\n    A ${r.answered ? "" : "[couldn't answer] "}${r.text}`;
    }),
  );
  console.log(answers.join("\n"));
}

await Promise.all(
  process.argv
    .slice(2)
    .filter((a) => a !== "--ask")
    .map((s) => one(s).catch((e) => console.log(s, e))),
);
await sql.end();
