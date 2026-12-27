import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { newId } from "@relay/core";
import { type AutomationDefinition, emptyDefinition, type WebhookTrigger } from "@relay/core/automations";
import { createDb, eq, schema, sql } from "@relay/db";
import { createAutomations } from "../src/automations/runtime";

/*
 * "A webhook arrives" on the local drill database: the person is found by phone number or added, the run
 * gets the values, the run rules hold, and marketing templates aren't sent to people who opted out.
 * Nothing leaves this machine: messages stop in a pretend outbox.
 */
const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
assert.match(URL, /localhost|127\.0\.0\.1/);
const { db, sql: pg } = createDb(URL);
const automations = createAutomations({
  db,
  redis: { publish: async () => 0 },
  outbox: { add: async () => ({}) } as never,
  outboxJobOptions: {},
  databaseUrl: URL,
  listenUrl: URL,
});
const worker = automations.worker();
const R = schema.webhookRequest;
const T = `w${Date.now().toString(36)}`;
const [org, branch, channel] = [`org_${T}`, `br_${T}`, `ch_${T}`];

async function until<X>(what: string, fn: () => Promise<X | null | undefined | false>, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as X;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function live(
  o: {
    trigger?: Partial<WebhookTrigger>;
    rules?: Partial<AutomationDefinition["rules"]>;
    nodes?: AutomationDefinition["nodes"];
    status?: "live" | "paused";
  } = {},
) {
  const id = newId("automation");
  const versionId = newId("automationVersion");
  const def = emptyDefinition({
    type: "webhook",
    phonePath: "phone",
    country: "AE",
    namePath: "name",
    pick: [{ name: "order", path: "order.id" }],
    ...o.trigger,
  });
  def.rules = { ...def.rules, ...o.rules };
  def.nodes = o.nodes ?? [
    {
      id: "note",
      type: "add_note",
      version: 1,
      config: { text: "Order {{webhook.order}} for {{contact.first_name}}" },
    },
  ];
  def.edges = [{ id: "e", source: "trigger", sourceHandle: "next", target: def.nodes[0]?.id ?? "" }];
  await db.insert(schema.automation).values({
    id,
    organizationId: org,
    branchId: branch,
    name: "Hook",
    channelAccountId: channel,
    status: o.status ?? "live",
    draft: def,
    liveVersionId: versionId,
    triggerType: "webhook",
  });
  await db.insert(schema.automationVersion).values({
    id: versionId,
    automationId: id,
    organizationId: org,
    number: 1,
    definition: def,
    checksum: "test",
  });
  return id;
}

/** A request as the API stores it, and what became of it. */
async function arrive(automationId: string, data: unknown) {
  const id = newId("webhookRequest");
  await db.insert(R).values({ id, organizationId: org, automationId, data, result: "received" });
  await automations.kairos.start(
    automations.router,
    { kind: "webhook", organizationId: org, branchId: branch, automationId, requestId: id },
    {
      tenantId: org,
      serialKey: `webhook:${(data as { phone?: string }).phone}`,
      idempotencyKey: `webhook:${id}`,
    },
  );
  return id;
}
const outcome = (id: string) =>
  until("the request's result", async () => {
    const [r] = await db.select().from(R).where(eq(R.id, id));
    return r && r.result !== "received" ? r : null;
  });
const ended = (runId: string) =>
  until("the run to end", async () => {
    const r = await automations.kairos.getRun(runId);
    return r && ["completed", "failed", "cancelled"].includes(r.run.status) ? r : null;
  });
/** The request's result, once its run has ended. */
async function through(automationId: string, data: unknown) {
  const r = await outcome(await arrive(automationId, data));
  if (r.runId) await ended(r.runId);
  return r;
}
const contacts = (phone: string) =>
  db
    .select()
    .from(schema.contact)
    .where(sql`${schema.contact.organizationId} = ${org} and ${schema.contact.phone} = ${phone}`);
const messages = (contactId: string) =>
  db
    .select({ type: schema.message.type, content: schema.message.content })
    .from(schema.message)
    .innerJoin(schema.conversation, eq(schema.conversation.id, schema.message.conversationId))
    .where(eq(schema.conversation.contactId, contactId))
    .orderBy(schema.message.createdAt);

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Lumen Hooks", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Marina", slug: T });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Hooks test",
    credentials: "test",
    status: "active",
    branchId: branch,
    providerMeta: { wabaId: `waba_${T}` },
  });
  await automations.startWorker(worker);
});
after(async () => {
  await worker.stop();
  await pg`delete from kairos.wakeup where tenant_id = ${org}`;
  await pg`delete from kairos.run where tenant_id = ${org}`;
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await pg.end();
  process.exit(0);
});

describe("a webhook starts an automation", () => {
  it("for someone new: added once, with a closed chat, and the values in the messages", async () => {
    const id = await live({ rules: { skipIfInAnotherRun: false } });
    const r = await through(id, { phone: "050 123 4567", name: "Asha Rao", order: { id: 1001 } });
    assert.equal(r.result, "started");
    const [asha, ...more] = await contacts("971501234567");
    assert.equal(more.length, 0);
    assert.deepEqual([asha?.name, asha?.source, asha?.id], ["Asha Rao", "webhook", r.contactId]);
    const [chat] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.contactId, asha?.id ?? ""));
    assert.deepEqual([chat?.status, chat?.assignedUserId, chat?.automationRunId], ["closed", null, null]);
    const [note] = await messages(asha?.id ?? "");
    assert.equal((note?.content as { text?: string } | undefined)?.text, "Order 1001 for Asha");
    // Written another way, it's the same person; the name they have stays.
    const again = await through(id, { phone: "+971-50-123-4567", name: "Someone else", order: { id: 1002 } });
    assert.equal(again.contactId, asha?.id);
    assert.deepEqual(
      (await contacts("971501234567")).map((c) => c.name),
      ["Asha Rao"],
    );
  });

  it("adds someone once when two events about them come together", async () => {
    const a = await live({ rules: { skipIfInAnotherRun: false } });
    const b = await live({ rules: { skipIfInAnotherRun: false } });
    const data = { phone: "971501234599", order: { id: 1 } };
    const all = await Promise.all((await Promise.all([a, b, a, b].map((x) => arrive(x, data)))).map(outcome));
    assert.ok(all.every((r) => ["started", "chat_in_automation"].includes(r.result)));
    assert.equal((await contacts("971501234599")).length, 1);
  });

  it("names a contact who had no name", async () => {
    await db
      .insert(schema.contact)
      .values({ id: `ct_${T}_n`, organizationId: org, branchId: branch, phone: "971501234500" });
    await through(await live(), { phone: "0501234500", name: "Ravi", order: {} });
    assert.equal((await contacts("971501234500"))[0]?.name, "Ravi");
  });

  it("says why it didn't start", async () => {
    const id = await live({ trigger: { addContacts: false } });
    assert.equal((await through(id, { name: "x" })).result, "no_phone");
    assert.equal((await through(id, { phone: "call me" })).result, "bad_phone");
    assert.equal((await through(id, { phone: "0501239999" })).result, "not_a_contact");
    assert.equal((await contacts("971501239999")).length, 0);
    assert.equal((await through(await live({ status: "paused" }), { phone: "0501234567" })).result, "paused");
    await db
      .update(schema.channelAccount)
      .set({ status: "disconnected" })
      .where(eq(schema.channelAccount.id, channel));
    assert.equal((await through(id, { phone: "0501234567" })).result, "number_unavailable");
    await db
      .update(schema.channelAccount)
      .set({ status: "active" })
      .where(eq(schema.channelAccount.id, channel));
  });

  it("keeps to the run rules", async () => {
    const once = await live({ rules: { reentry: "once", skipIfInAnotherRun: false } });
    assert.equal((await through(once, { phone: "0501234601" })).result, "started");
    assert.equal((await through(once, { phone: "0501234601" })).result, "already_entered");
    const cool = await live({ rules: { reentry: "cooldown", cooldownHours: 24, skipIfInAnotherRun: false } });
    assert.equal((await through(cool, { phone: "0501234601" })).result, "started");
    assert.equal((await through(cool, { phone: "0501234601" })).result, "cooldown");

    // Someone who is waiting in another automation.
    const waits = await live({
      nodes: [{ id: "w", type: "wait", version: 1, config: { mode: "delay", amount: 1, unit: "days" } }],
    });
    const first = await outcome(await arrive(waits, { phone: "0501234602" }));
    assert.equal(first.result, "started");
    const next = await live();
    assert.equal((await through(next, { phone: "0501234602" })).result, "chat_in_automation");
    await automations.kairos.cancel(first.runId ?? "");

    // A chat a team member has.
    const user = `usr_${T}`;
    await db.insert(schema.user).values({ id: user, name: "Priya", email: `${T}@lumen.test` });
    const [theirs] = await contacts("971501234601");
    await db
      .update(schema.conversation)
      .set({ assignedUserId: user })
      .where(eq(schema.conversation.contactId, theirs?.id ?? ""));
    assert.equal((await through(next, { phone: "0501234601" })).result, "chat_assigned");
    await db.delete(schema.user).where(eq(schema.user.id, user));
  });
});

describe("templates and people who opted out", () => {
  async function template(purpose: "marketing" | "utility") {
    const id = newId("template");
    await db.insert(schema.messageTemplate).values({
      id,
      organizationId: org,
      name: `${purpose}_${T}`,
      slug: `${purpose}_${T}`,
      language: "en",
      purpose,
      content: { header: null, body: "Hello {{name}}", footer: null, buttons: [], samples: { name: "Asha" } },
    } as never);
    await db.insert(schema.templateChannel).values({
      id: newId("templateChannel"),
      templateId: id,
      channelAccountId: channel,
      organizationId: org,
      scope: `waba_${T}`,
      status: "ready",
    } as never);
    return id;
  }
  const sends = (templateId: string) =>
    live({
      rules: { skipIfInAnotherRun: false, typing: false },
      nodes: [
        {
          id: "t",
          type: "send_template",
          version: 1,
          config: {
            templateId,
            values: { name: "{{contact.first_name}}" },
            waitForReply: false,
            saveAs: "",
            timeoutMinutes: 1440,
            replyButtons: [],
          },
        },
      ],
    });

  it("doesn't send marketing to them, but still what they need to know", async () => {
    const marketing = await sends(await template("marketing"));
    const utility = await sends(await template("utility"));
    const data = { phone: "0501234700", name: "Noor" };
    const before = await through(marketing, data);
    assert.equal(before.result, "started");
    const contactId = before.contactId ?? "";
    assert.equal((await messages(contactId)).length, 1);

    for (const scope of [channel, null]) {
      await db.delete(schema.contactOptOut).where(eq(schema.contactOptOut.contactId, contactId));
      await db.insert(schema.contactOptOut).values({
        id: newId("contactOptOut"),
        organizationId: org,
        contactId,
        channelAccountId: scope,
        source: "reply",
      });
      const r = await through(marketing, data);
      const run = await automations.kairos.getRun(r.runId ?? "");
      const step = run?.steps.find((s) => s.name === "send_template:t#1");
      assert.deepEqual(step?.result, { ok: false, reason: "opted_out" });
    }
    assert.equal((await messages(contactId)).length, 1);
    await through(utility, data);
    assert.equal((await messages(contactId)).length, 2);
  });
});
