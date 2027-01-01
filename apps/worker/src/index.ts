import "./errors";
import { createServer } from "node:http";
import {
  aiConfigured,
  anthropicKey,
  createEmbedder,
  createModelCaller,
  createPhotoDescriber,
  createSpeaker,
  createTextPhotoReader,
  createTranscriber,
  defaultMonthlyCredits,
  learnModels,
  modelFor,
  speechConfigured,
} from "@relay/agent";
import { snsTopics } from "@relay/channels";
import {
  type ExportJob,
  env,
  fileStorage,
  type PreviewJob,
  queues,
  type SignalJob,
  sesConfig,
} from "@relay/core";
import { and, calendarDepsFrom, createDb, eq, schema, settleCreditOverage } from "@relay/db";
import { catalogEmbeddingDimensions } from "@relay/db/schema";
import { createEmailOutbox, createEmailSender, type EmailJob, providerFromEnv } from "@relay/email";
import { reportError } from "@relay/errors";
import { watchJobs } from "@relay/errors/jobs";
import { flushErrors } from "@relay/errors/node";
import { type Job, Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { type ChatLessonJob, createChatLessonProcessor, lessonDimensions } from "./agent/chat-lessons";
import { createQuestionAsker } from "./agent/check-answers";
import { createFirstDayEmails } from "./agent/first-day-emails";
import { createKnowledgeProcessor, type KnowledgeJob } from "./agent/knowledge";
import { createLearnProcessor, type LearnJob } from "./agent/learn";
import { createPhotoReader } from "./agent/photos";
import { createVoiceListener } from "./agent/voice";
import { createCallTurns } from "./automations/call-api";
import { createAutomations } from "./automations/runtime";
import { type CalendarJob, createMeetingJobs, meetingWebhookAddress } from "./bookings/meetings";
import { createBookingReminders } from "./bookings/reminders";
import { createBroadcastEngine, outboxJobOptions } from "./broadcasts/engine";
import { createCallFiles } from "./calls/recording";
import { createCallSweep } from "./calls/sweep";
import { createVoiceAnswer } from "./calls/voice/answer";
import { type EmbedJob as CatalogEmbedJob, createCatalogEmbedder } from "./catalog/embed";
import { type ImportJob as CatalogImportJob, createCatalogImporter } from "./catalog/import";
import { type MediaJob as CatalogMediaJob, createCatalogMediaProcessor } from "./catalog/media";
import { createMediaProcessor } from "./channels/media";
import { createOnboardingProcessor, type OnboardingJob } from "./channels/onboarding";
import { createOutboxProcessor, type OutboxJob } from "./channels/outbox";
import { connectChannels } from "./channels/registry";
import { createSesQueueReader, createSqs } from "./channels/ses-queue";
import { createSignalProcessor } from "./channels/signals";
import { createTemplateProcessor, type TemplateJob } from "./channels/templates";
import { createWebhookProcessor, type MediaJob, type WebhookJob } from "./channels/webhooks";
import { createExportProcessor } from "./contacts/export";
import { createImportProcessor, type ImportJob } from "./contacts/import";
import { createReadProcessor, type ReadJob } from "./contacts/read";
import { createSnoozeWaker } from "./conversations/snooze";
import { createPreviewProcessor } from "./files/preview";
import { createFileSweep } from "./files/sweep";
import { onePerOrg } from "./lib/per-org";
import { createChatStateCheck } from "./maintenance/chat-state";
import { createRequeue, redisMemory } from "./maintenance/requeue";
import { createSystemHealth } from "./maintenance/system-health";
import { createWebhookCopySweep } from "./maintenance/webhook-copies";
import { createPlannedSender } from "./planned/send";
import { createExpoPush } from "./push/expo";
import { createTellPhones, type PushJob } from "./push/news";
import { createPushProcessor } from "./push/send";

const config = env();
/** A timer that couldn't be set up: whatever it does won't happen until the next start. */
const notScheduled = (area: string) => (err: unknown) =>
  void reportError(err, { area, group: "timer not set up" });
const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
connectChannels(connection);
/*
 * Two sets of database connections: messages (coming in, going out, automations) and everything else, so
 * a big import or a broadcast being prepared never makes a reply wait for a free connection.
 */
const { db, sql } = createDb(config.DATABASE_URL, { max: 10 });
const { db: background, sql: backgroundSql } = createDb(config.DATABASE_URL, { max: 5 });

/* Emails: every email Relay sends is rendered and handed to the provider here, with retries. */
const emailProvider = providerFromEnv();
const emails = new Worker<EmailJob>(
  queues.emails,
  createEmailSender({ db: background, provider: emailProvider }),
  {
    connection,
    concurrency: 5,
  },
);
watchJobs(emails, { area: "account emails", about: (d: EmailJob) => ({ ids: { emailId: d.logId } }) });
emails.on("ready", () => console.log(`emails worker ready (provider: ${emailProvider.name})`));

/* Notifications on the team's phones: who hears about a chat, and how (push/send.ts). */
const pushQueue = new Queue<PushJob>(queues.push, { connection });
const tellPhones = createTellPhones(pushQueue);
const push = new Worker<PushJob>(
  queues.push,
  createPushProcessor({
    db: background,
    redis: connection,
    expo: createExpoPush({ url: config.EXPO_PUSH_URL, accessToken: config.EXPO_ACCESS_TOKEN }),
    queue: pushQueue,
  }),
  { connection, concurrency: 10 },
);
watchJobs(push, { area: "phone notifications" });

/* Automations run on Kairos (Postgres only): durable steps, waits for replies, delays. */
const automationOutbox = new Queue(queues.outbox, { connection });
const automationSignals = new Queue(queues.signals, { connection });
/* Google Calendars for bookings (null without Google or the encryption key: Relay's own book only). */
const bookingCalendar = calendarDepsFrom(config);
/** GPT wrote a reply Claude should have: worth knowing, since an expired key looks like nothing's wrong. */
const claudeFailed = (err: unknown) => reportError(err, { area: "ai agent", group: "claude didn't answer" });

const automations = createAutomations({
  db,
  redis: connection,
  outbox: automationOutbox,
  outboxJobOptions,
  databaseUrl: config.DATABASE_URL,
  listenUrl: config.KAIROS_LISTEN_URL,
  signals: automationSignals,
  linkBase: config.WEB_URL,
  tellPhones,
  apiCalls: config.CHANNEL_SECRET_KEY
    ? {
        secretKey: config.CHANNEL_SECRET_KEY,
        allowPrivate: config.AGENT_TOOLS_ALLOW_PRIVATE === "1",
        turn: createCallTurns(connection),
      }
    : null,
  ai: aiConfigured(config)
    ? {
        callModel: createModelCaller(config, { onFallback: claudeFailed }),
        embed: createEmbedder(config),
        embedCatalog: createEmbedder(config, { dimensions: catalogEmbeddingDimensions }),
        hearVoiceNotes: createVoiceListener({
          db,
          redis: connection,
          storage: fileStorage(),
          transcribe: createTranscriber(config),
        }),
        seePhotos: createPhotoReader({
          db,
          redis: connection,
          storage: fileStorage(),
          describe: createPhotoDescriber(config),
        }),
        voiceReplies: speechConfigured(config)
          ? { speak: createSpeaker(config), storage: fileStorage() }
          : null,
        calendar: bookingCalendar,
        ownTools: config.CHANNEL_SECRET_KEY
          ? {
              secretKey: config.CHANNEL_SECRET_KEY,
              allowPrivate: config.AGENT_TOOLS_ALLOW_PRIVATE === "1",
            }
          : null,
      }
    : {
        callModel: null,
        embed: null,
        embedCatalog: null,
        hearVoiceNotes: null,
        seePhotos: null,
        voiceReplies: null,
      },
});
const automationWorker = automations.worker();

/* Booking reminders: a sweep every minute sends each one once. */
const stopBookingReminders = createBookingReminders({
  db,
  calendar: bookingCalendar,
  outbox: automationOutbox,
  outboxJobOptions,
}).start();
console.log(aiConfigured(config) ? "AI agent ready" : "AI agent off (no OPENAI_API_KEY)");

/* AI agent knowledge: read, cut into pieces and embed each source the business adds. */
const indexKnowledge = createKnowledgeProcessor({
  db: background,
  storage: fileStorage(),
  embed: aiConfigured(config) ? createEmbedder(config) : null,
  readPhoto: aiConfigured(config) ? createTextPhotoReader(config) : null,
});
const knowledge = new Worker<KnowledgeJob>(queues.knowledge, (job) => indexKnowledge(job).then(() => {}), {
  connection,
  concurrency: 2,
});
watchJobs(knowledge, {
  area: "agent knowledge",
  about: (d: KnowledgeJob) => ({ ids: { sourceId: d.sourceId } }),
});

/*
 * Getting to know a business: from its website, files or notes ("learn"), and from its own chats
 * ("chats"). A few at once: people wait for these.
 */
const askAgent = aiConfigured(config)
  ? createQuestionAsker({
      db: background,
      callModel: createModelCaller(config, { onFallback: claudeFailed }),
      embed: createEmbedder(config),
    })
  : null;
const learnBusiness = createLearnProcessor({
  db: background,
  callModel: aiConfigured(config) ? createModelCaller(config, { onFallback: claudeFailed }) : null,
  models: learnModels(process.env),
  index: indexKnowledge,
  ask: askAgent,
});
const learnFromChats = createChatLessonProcessor({
  db: background,
  callModel: aiConfigured(config) ? createModelCaller(config, { onFallback: claudeFailed }) : null,
  models: learnModels(process.env),
  embed: aiConfigured(config) ? createEmbedder(config, { dimensions: lessonDimensions }) : null,
  ask: askAgent,
});
const learn = new Worker<LearnJob | ChatLessonJob>(
  queues.learn,
  (job) => (job.name === "chats" ? learnFromChats(job) : learnBusiness(job)),
  { connection, concurrency: 3 },
);
watchJobs(learn, {
  area: "getting to know a business",
  about: (d: LearnJob) => ({ ids: { runId: d.runId } }),
});

/* The catalogue: embed changed items (a branch at a time, batched) so Mira finds them by meaning. */
const embedCatalog = createCatalogEmbedder({
  db: background,
  embed: aiConfigured(config) ? createEmbedder(config, { dimensions: catalogEmbeddingDimensions }) : null,
});
const catalogQueue = new Queue(queues.catalog, { connection });
const catalogMediaQueue = new Queue(queues.catalogMedia, { connection });
const importCatalog = createCatalogImporter({
  db: background,
  storage: fileStorage(),
  media: catalogMediaQueue,
  embedSoon: (organizationId, branchId) =>
    catalogQueue.add(
      "embed",
      { organizationId, branchId },
      {
        jobId: `embed_${branchId}_${Math.floor(Date.now() / 10_000)}`,
        delay: 2_000,
        attempts: 3,
        removeOnComplete: true,
      },
    ),
});
type CatalogJob = CatalogEmbedJob | CatalogImportJob;
const catalog = new Worker<CatalogJob>(
  queues.catalog,
  onePerOrg<CatalogJob>(
    connection,
    "catalog",
    (job) => job.data.organizationId,
    async (job) => {
      if (job.name === "embed") return embedCatalog(job as Job<CatalogEmbedJob>);
      if (job.name === "import-read") return importCatalog.read(job as Job<CatalogImportJob>);
      if (job.name === "import") return importCatalog.run(job as Job<CatalogImportJob>);
    },
  ),
  { connection, concurrency: 2 },
);
watchJobs(catalog, { area: "catalogue", about: (d: CatalogJob) => ({ orgId: d.organizationId }) });
void automations
  .startWorker(automationWorker)
  .then(() =>
    console.log(`automations worker ready${config.KAIROS_LISTEN_URL ? " (instant wake-ups)" : " (polling)"}`),
  )
  // Without it no automation or AI agent answers anybody.
  .catch((err) => reportError(err, { area: "automations", level: "fatal", group: "start" }));

/* Channel webhooks: stored raw by the API, turned into contacts, conversations and messages here. */
const mediaQueue = new Queue<MediaJob>(queues.media, { connection });
const webhooks = new Worker<WebhookJob>(
  queues.webhooks,
  createWebhookProcessor({
    db,
    mediaQueue,
    redis: connection,
    onInbound: automations.onInbound,
    inboundCall: automations.inboundCall,
    afterInbound: automations.kairos.nudge,
    tellPhones,
  }),
  {
    connection,
    // Jobs mostly wait for the database together (@relay/core/batch), so many at once cost few connections.
    concurrency: 50,
  },
);
/*
 * SES news from the SQS queue: the copy of what SNS also sends the webhook, kept for days, so emails
 * that arrived while the API was down still come in. Needs the queue and the SES keys.
 */
const ses = sesConfig(config);
const sesQueueJobs = new Queue<WebhookJob>(queues.webhooks, { connection });
const stopSesQueue =
  config.SES_SQS_QUEUE_URL && ses.accessKeyId && ses.secretAccessKey
    ? createSesQueueReader({
        db,
        sqs: createSqs(ses, config.SES_SQS_QUEUE_URL),
        webhooks: sesQueueJobs,
        topics: snsTopics(config.SES_SNS_TOPIC_ARNS),
      }).start()
    : null;
if (!stopSesQueue) console.log("ses queue reader off (no SES_SQS_QUEUE_URL or SES keys)");

/*
 * Outbound channel messages, with per-number throttling and safe retries. Two lines: replies (people,
 * automations, the AI agent) and broadcasts, so a big broadcast never holds up a reply.
 */
const sendOutbound = createOutboxProcessor({ db, redis: connection });
// A send mostly waits for Meta to answer, so many run at once.
const outbox = new Worker<OutboxJob>(queues.outbox, sendOutbound, { connection, concurrency: 60 });
const outboxBulk = new Worker<OutboxJob>(queues.outboxBulk, sendOutbound, { connection, concurrency: 100 });
for (const sender of [outbox, outboxBulk])
  watchJobs(sender, { area: "sending", about: (d: OutboxJob) => ({ ids: { messageId: d.messageId } }) });

/* Read receipts and "typing…" for customers: small, many, best effort. */
const signals = new Worker<SignalJob>(queues.signals, createSignalProcessor({ db }), {
  connection,
  concurrency: 20,
});
watchJobs(signals, { area: "read signals", about: (d: SignalJob) => ({ ids: { messageId: d.messageId } }) });

/* After Embedded Signup: coexistence contact and history sync requests (see channels/onboarding.ts). */
const onboarding = new Worker<OnboardingJob>(
  queues.onboarding,
  createOnboardingProcessor({ db: background }),
  {
    connection,
    concurrency: 5,
  },
);
watchJobs(onboarding, {
  area: "connecting numbers",
  about: (d: OnboardingJob) => ({ ids: { channelId: d.channelAccountId } }),
});

/* Replies people wrote for later (planned/send.ts). */
const sendPlanned = createPlannedSender({
  db,
  redis: connection,
  outbox: automationOutbox,
  outboxJobOptions,
  kairos: automations.kairos,
  tellPhones,
});
const plannedQueue = new Queue(queues.planned, { connection });
void plannedQueue
  .upsertJobScheduler(
    "tick",
    { every: 10_000 },
    { name: "tick", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("planned messages"));
const planned = new Worker(queues.planned, () => sendPlanned(), { connection, concurrency: 1 });
watchJobs(planned, { area: "planned messages" });

/* Housekeeping on a timer. One scheduler entry per job, so several workers never double up. */
const maintenanceQueue = new Queue(queues.maintenance, { connection });
// Bought AI credits: last month's use beyond the allowance comes off the balance, once.
void maintenanceQueue
  .upsertJobScheduler(
    "settle-credits",
    { every: 60 * 60_000 },
    { name: "settle-credits", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
void maintenanceQueue
  .upsertJobScheduler(
    "wake-snoozed",
    { every: 60_000 },
    { name: "wake-snoozed", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
void maintenanceQueue
  .upsertJobScheduler(
    "sweep-files",
    { pattern: "30 3 * * *" },
    { name: "sweep-files", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// Raw webhook copies older than 30 days are deleted every night (maintenance/webhook-copies.ts).
void maintenanceQueue
  .upsertJobScheduler(
    "sweep-webhook-copies",
    // In India's night, whatever clock the server keeps.
    { pattern: "50 3 * * *", tz: "Asia/Kolkata" },
    { name: "sweep-webhook-copies", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// Template reviews: Meta tells us by webhook, but a missed one (a changed tunnel, an outage) must not
// leave a template "in review" forever, so pending ones are re-checked every 10 minutes.
void maintenanceQueue
  .upsertJobScheduler(
    "check-template-reviews",
    { every: 10 * 60_000 },
    { name: "check-template-reviews", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// Webhook events and outgoing messages whose queue job went missing (Redis was down or lost data) are
// put back every minute from Postgres (maintenance/requeue.ts).
void maintenanceQueue
  .upsertJobScheduler(
    "requeue-stuck",
    { every: 60_000 },
    { name: "requeue-stuck", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// Voice calls whose end never arrived are settled (missed, failed, ended) every minute (calls/sweep.ts).
void maintenanceQueue
  .upsertJobScheduler(
    "settle-calls",
    { every: 60_000 },
    { name: "settle-calls", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// The inbox counts' facts, kept by database triggers, are checked every hour (maintenance/chat-state.ts).
void maintenanceQueue
  .upsertJobScheduler(
    "check-chat-state",
    { every: 60 * 60_000 },
    { name: "check-chat-state", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
// A business's first day: the morning after it, and one reminder when it stopped halfway (agent/first-day-emails.ts).
void maintenanceQueue
  .upsertJobScheduler(
    "first-day-emails",
    { every: 15 * 60_000 },
    { name: "first-day-emails", opts: { removeOnComplete: 10, removeOnFail: 50 } },
  )
  .catch(notScheduled("housekeeping"));
const templatesQueue = new Queue(queues.templates, { connection });
async function checkTemplateReviews() {
  const rows = await background
    .selectDistinct({ id: schema.templateChannel.channelAccountId })
    .from(schema.templateChannel)
    .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.templateChannel.channelAccountId))
    .where(and(eq(schema.templateChannel.status, "in_review"), eq(schema.channelAccount.status, "active")));
  for (const r of rows)
    await templatesQueue.add(
      "sync",
      { action: "sync", channelAccountId: r.id },
      {
        jobId: `sync_${r.id}_${Math.floor(Date.now() / 600_000)}`,
        attempts: 2,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  return { accounts: rows.length };
}
const wakeSnoozed = createSnoozeWaker({ db: background, redis: connection });
const webhookQueue = new Queue(queues.webhooks, { connection });
const sweepOutbox = new Queue(queues.outbox, { connection });
const requeueStuck = createRequeue({
  db: background,
  redis: connection,
  webhooks: webhookQueue,
  outbox: sweepOutbox,
  outboxJobOptions,
});
const sweepFiles = createFileSweep({ db: background, storage: fileStorage() });
const sweepWebhookCopies = createWebhookCopySweep({ db: background });
const checkChatState = createChatStateCheck({ db: background });
const emailOutbox = createEmailOutbox({ db: background, connection });
const sendFirstDayEmails = createFirstDayEmails({
  db: background,
  outbox: emailOutbox,
  webUrl: config.WEB_URL,
  secret: config.BETTER_AUTH_SECRET,
});
const settleCalls = createCallSweep({ db: background, redis: connection });
const maintenance = new Worker(
  queues.maintenance,
  async (job) => {
    if (job.name === "wake-snoozed") return wakeSnoozed();
    if (job.name === "settle-credits") return settleCreditOverage(background);
    if (job.name === "check-template-reviews") return checkTemplateReviews();
    if (job.name === "sweep-files") return sweepFiles();
    if (job.name === "sweep-webhook-copies") return sweepWebhookCopies();
    if (job.name === "requeue-stuck") return requeueStuck();
    if (job.name === "settle-calls") return settleCalls();
    if (job.name === "check-chat-state") return checkChatState();
    if (job.name === "first-day-emails") return sendFirstDayEmails();
  },
  { connection, concurrency: 1 },
);
watchJobs(maintenance, { area: "housekeeping" });

/*
 * Google Calendar meetings for meeting automations: a read when Google pings (queued by the API), a
 * sweep every 15 minutes (renews Google's channel, catches missed pings), "before it starts" every
 * minute. One job at a time, so two reads of one calendar never race for its sync token.
 */
const calendarQueue = new Queue(queues.calendar, { connection });
const meetingJobs = bookingCalendar
  ? createMeetingJobs({
      db: background,
      deps: bookingCalendar,
      webhookAddress: meetingWebhookAddress(config.WEB_URL),
      startRouter: (input, opts) => automations.kairos.start(automations.router, input, opts),
    })
  : null;
const calendar = new Worker<CalendarJob>(
  queues.calendar,
  async (job) => (meetingJobs ? meetingJobs.process(job) : null),
  { connection, concurrency: 1 },
);
watchJobs(calendar, { area: "calendar" });
if (meetingJobs)
  for (const [name, every] of [
    ["sweep", 15 * 60_000],
    ["soon", 60_000],
  ] as const)
    void calendarQueue
      .upsertJobScheduler(name, { every }, { name, opts: { removeOnComplete: 10, removeOnFail: 50 } })
      .catch(notScheduled("calendar"));

/* Broadcasts: a tick every 10 s (start, prepare, send, sync, totals) and a reconcile every minute. */
const broadcastsQueue = new Queue(queues.broadcasts, { connection });
const bulkQueue = new Queue<OutboxJob>(queues.outboxBulk, { connection });
for (const [name, every] of [
  ["tick", 10_000],
  ["reconcile", 60_000],
] as const)
  void broadcastsQueue
    .upsertJobScheduler(
      `broadcast-${name}`,
      { every },
      { name, opts: { removeOnComplete: 20, removeOnFail: 50 } },
    )
    .catch(notScheduled("broadcasts"));
const broadcastEngine = createBroadcastEngine({
  db: background,
  redis: connection,
  outbox: bulkQueue,
  email: { webUrl: config.WEB_URL, secret: config.BETTER_AUTH_SECRET },
});
const broadcasts = new Worker(
  queues.broadcasts,
  async (job) => (job.name === "reconcile" ? broadcastEngine.reconcile() : broadcastEngine.tick()),
  // One at a time per worker; the database row locks keep several workers from clashing.
  { connection, concurrency: 1 },
);
watchJobs(broadcasts, { area: "broadcasts" });

/* Small previews of stored images and video frames, for the chat. */
const previewQueue = new Queue(queues.previews, { connection });
const previews = new Worker(
  queues.previews,
  createPreviewProcessor({ db: background, storage: fileStorage() }),
  {
    connection,
    concurrency: 2,
  },
);
watchJobs(previews, { area: "previews", about: (d: PreviewJob) => ({ ids: { fileId: d.fileId } }) });

/* Catalogue gallery files: prepared for WhatsApp (photos resized, videos converted), one at a time per business. */
const prepareCatalogMedia = createCatalogMediaProcessor({
  db: background,
  storage: fileStorage(),
  previews: previewQueue,
});
const catalogMedia = new Worker<CatalogMediaJob>(
  queues.catalogMedia,
  onePerOrg<CatalogMediaJob>(
    connection,
    "catalog-media",
    async (job) =>
      (
        await background
          .select({ org: schema.catalogMedia.organizationId })
          .from(schema.catalogMedia)
          .where(eq(schema.catalogMedia.id, job.data.mediaId))
          .limit(1)
      )[0]?.org ?? null,
    prepareCatalogMedia,
  ),
  { connection, concurrency: 3 },
);
watchJobs(catalogMedia, {
  area: "catalogue files",
  about: (d: CatalogMediaJob) => ({ ids: { mediaId: d.mediaId } }),
});

/* Customer media: copied from Meta into our storage soon after arrival. */
const downloadMedia = createMediaProcessor({ db: background, redis: connection, previewQueue });
/* Recorded calls: WhatsApp's transcript is fetched and kept, then summarised by Claude (when a key is set). */
const callFiles = createCallFiles({
  db: background,
  redis: connection,
  mediaQueue,
  callModel: anthropicKey(config) ? createModelCaller(config, { onFallback: claudeFailed }) : null,
  model: modelFor("fast", process.env, "claude"),
  monthlyCredits: defaultMonthlyCredits,
});
/* The AI agent answering WhatsApp calls by voice (OpenAI Realtime through the worker's voice bridge). */
const voiceAnswer = createVoiceAnswer({
  db,
  redis: connection,
  mediaQueue,
  env: config,
  embed: config.OPENAI_API_KEY ? createEmbedder(config) : null,
  monthlyCredits: defaultMonthlyCredits,
  callHelpers: automations.agents.callHelpers,
});
const media = new Worker<MediaJob>(
  queues.media,
  (job) =>
    job.name === "voice-answer"
      ? voiceAnswer(job)
      : job.name === "call-transcript"
        ? callFiles.transcript(job)
        : job.name === "call-summary"
          ? callFiles.summary(job)
          : downloadMedia(job),
  {
    connection,
    concurrency: 5,
  },
);
watchJobs(media, {
  area: "files and calls",
  about: (d: MediaJob) => ({ ids: { attachmentId: d.attachmentId, callId: d.callId } }),
});

watchJobs(webhooks, { area: "receiving", about: (d: WebhookJob) => ({ ids: { eventId: d.eventId } }) });

/* Contact imports from Excel or CSV: one at a time, rows in order, a batch at a time. */
const contactImports = new Worker<ImportJob>(queues.contacts, createImportProcessor({ db: background }), {
  connection,
  concurrency: 1,
});
watchJobs(contactImports, {
  area: "contact imports",
  about: (d: ImportJob) => ({ ids: { importId: d.importId } }),
});

/* Contacts files: reading uploaded spreadsheets and writing exports, off the API's CPU. */
const readFile = createReadProcessor({ db: background });
const writeExport = createExportProcessor({ db: background, sql: backgroundSql });
const contactFiles = new Worker(
  queues.contactFiles,
  async (job: Job) => {
    if (job.name === "read") return readFile(job as Job<ReadJob>);
    if (job.name === "export") return writeExport(job as Job<ExportJob>);
    throw new Error(`Unknown contacts file job "${job.name}".`);
  },
  { connection, concurrency: 3 },
);
watchJobs(contactFiles, { area: "contact files" });

/* Message templates: publishing to channels, removing, importing. */
const templates = new Worker<TemplateJob>(
  queues.templates,
  createTemplateProcessor({ db: background, redis: connection }),
  {
    connection,
    concurrency: 5,
  },
);
watchJobs(templates, { area: "templates" });

/* How long messages wait, for /admin and the log. */
const systemHealth = createSystemHealth({
  db,
  redis: connection,
  queues: [webhookQueue, automationOutbox, bulkQueue, mediaQueue, automationSignals],
});
const stopSystemHealth = systemHealth.start();

/* Health check for the process manager (and the local launcher): 200 while the workers run. */
const port = Number(process.env.WORKER_PORT ?? 3202);
const health = createServer((_req, res) => {
  void (async () => {
    const workersOk =
      emails.isRunning() &&
      webhooks.isRunning() &&
      outbox.isRunning() &&
      outboxBulk.isRunning() &&
      media.isRunning() &&
      templates.isRunning();
    // Redis: reachable, and how full (jobs fail once maxmemory is reached with noeviction).
    const redis = await Promise.race([
      redisMemory(connection).then((m) => ({ ok: true, ...m })),
      new Promise<{ ok: false }>((r) => setTimeout(() => r({ ok: false }), 1000)),
    ]).catch(() => ({ ok: false as const }));
    const ok = workersOk && redis.ok;
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        ok,
        redis,
        system: systemHealth.latest(),
        workers: {
          emails: emails.isRunning(),
          webhooks: webhooks.isRunning(),
          outbox: outbox.isRunning(),
          outboxBulk: outboxBulk.isRunning(),
          media: media.isRunning(),
          templates: templates.isRunning(),
          contacts: contactImports.isRunning(),
          contactFiles: contactFiles.isRunning(),
          signals: signals.isRunning(),
          maintenance: maintenance.isRunning(),
          previews: previews.isRunning(),
          broadcasts: broadcasts.isRunning(),
          knowledge: knowledge.isRunning(),
          learn: learn.isRunning(),
        },
        automations: { busy: automationWorker.busy, ...automationWorker.stats },
      }),
    );
  })();
});
health.listen(port, config.HOST, () => console.log(`worker health on ${config.HOST}:${port}`));

async function shutdown() {
  health.close();
  stopBookingReminders();
  stopSystemHealth();
  await stopSesQueue?.();
  // Automations first: running steps finish (up to 25 s) and the rest is handed back.
  await automations.kairos.close();
  await Promise.all([
    automationOutbox.close(),
    automationSignals.close(),
    emails.close(),
    push.close(),
    pushQueue.close(),
    planned.close(),
    plannedQueue.close(),
    webhooks.close(),
    outbox.close(),
    outboxBulk.close(),
    media.close(),
    catalogMedia.close(),
    catalog.close(),
    templates.close(),
    contactImports.close(),
    contactFiles.close(),
    signals.close(),
    onboarding.close(),
    maintenance.close(),
    previews.close(),
    broadcasts.close(),
    knowledge.close(),
    learn.close(),
    broadcastsQueue.close(),
    bulkQueue.close(),
    previewQueue.close(),
    maintenanceQueue.close(),
    emailOutbox.close(),
    templatesQueue.close(),
    mediaQueue.close(),
    webhookQueue.close(),
    sesQueueJobs.close(),
    calendar.close(),
    calendarQueue.close(),
    sweepOutbox.close(),
  ]);
  connection.disconnect();
  await Promise.all([sql.end(), backgroundSql.end()]);
  await flushErrors();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
